import { and, eq, gt, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { agentContext, type PreviewRequest } from '../../../../libs/contracts/agents.ts';
import { agentPreviews, entries, messages, revisions } from '../../../../libs/db/schema.ts';
import { checkId, conflict, one } from '../access/permissions.ts';
import type { Transaction } from '../database.ts';
import { profiles } from './profiles.ts';

export async function currentPreview(
  tx: Transaction,
  person: { id: string; sessionId: string },
  channelId: string,
  id: string,
  entryId?: string,
) {
  const selection = one(
    await tx
      .select()
      .from(agentPreviews)
      .where(
        and(
          eq(agentPreviews.id, checkId(id)),
          eq(agentPreviews.channelId, channelId),
          entryId ? eq(agentPreviews.entryId, checkId(entryId)) : undefined,
          eq(agentPreviews.userId, person.id),
          eq(agentPreviews.sessionId, person.sessionId),
          gt(agentPreviews.expiresAt, new Date()),
        ),
      ),
  );
  const input = await agentInput(tx, selection.projectId, channelId, selection.entryId, selection);
  return { selection, input };
}

// Previews and queued jobs rebuild the context from authorized, current records.
// Message IDs identify immutable texts, including the exact knowledge revision.
export async function agentInput(
  tx: Transaction,
  projectId: string,
  channelId: string,
  entryId: string,
  selection: PreviewRequest,
  phase: 'start' | 'publish' = 'start',
) {
  const profile = one((await profiles(tx, projectId)).filter((p) => p.id === selection.profileId));
  if (profile.version !== selection.version) conflict();
  const task = one(
    await tx
      .select({ revision: revisions.revision, body: messages.body })
      .from(entries)
      .innerJoin(
        revisions,
        and(
          eq(revisions.entryId, entries.id),
          // A late reply may refer only to the exact text authorized at dispatch.
          eq(revisions.revision, phase === 'publish' ? selection.revision : entries.revision),
        ),
      )
      .innerJoin(messages, eq(messages.id, revisions.messageId))
      .where(
        and(
          eq(entries.channelId, channelId),
          eq(entries.id, checkId(entryId)),
          eq(entries.kind, 'task'),
        ),
      ),
  );
  if (task.revision !== selection.revision) conflict();

  const rows = selection.sourceIds.length
    ? await tx
        .select({ id: messages.id, body: messages.body, revision: revisions.revision })
        .from(messages)
        .leftJoin(revisions, eq(revisions.messageId, messages.id))
        .leftJoin(entries, eq(entries.id, revisions.entryId))
        .where(
          and(
            eq(messages.channelId, channelId),
            eq(messages.origin, 'human'),
            inArray(messages.id, selection.sourceIds),
            ne(messages.body, ''),
            or(
              isNull(revisions.id),
              and(
                eq(entries.kind, 'knowledge'),
                isNotNull(entries.approvedBy),
                eq(entries.revision, revisions.revision),
              ),
            ),
          ),
        )
    : [];
  const sources = selection.sourceIds.map((id) => {
    const item = one(rows.filter((row) => row.id === id));
    return { ...item, kind: item.revision === null ? 'message' : 'knowledge' };
  });
  return agentContext.parse({ profile, entryId, revision: task.revision, task: task.body, sources });
}
