import { Body, Controller, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { and, eq, gt, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import {
  agentContext,
  agentPreview,
  previewRequest,
  type PreviewRequest,
} from '../../../../libs/contracts/agents.ts';
import { agentPreviews, entries, messages, revisions } from '../../../../libs/db/schema.ts';
import { channelAccess, checkId, conflict, ensureWriter, one } from '../access/permissions.ts';
import { db, type Transaction } from '../database.ts';
import { requireUser } from '../identity/auth.ts';
import { simulate } from '../providers/simulation.ts';
import { profiles } from './profiles.ts';

// Both operations rebuild the context from authorized, current records.
// Message IDs identify immutable texts, including the exact knowledge revision.
async function context(
  tx: Transaction,
  projectId: string,
  channelId: string,
  entryId: string,
  selection: PreviewRequest,
) {
  const profile = one((await profiles(tx, projectId)).filter((p) => p.id === selection.profileId));
  if (profile.version !== selection.version) conflict();
  const task = one(
    await tx
      .select({ revision: entries.revision, body: messages.body })
      .from(entries)
      .innerJoin(
        revisions,
        and(eq(revisions.entryId, entries.id), eq(revisions.revision, entries.revision)),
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

@Controller('api/v1/channels/:channelId/entries/:entryId/preview')
export class PreviewController {
  @Post()
  async create(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('entryId') entryId: string,
    @Body() body: unknown,
  ) {
    const { id: userId, sessionId } = await requireUser(req);
    return db.transaction(
      async (tx) => {
        const { projectId, role } = await channelAccess(userId, channelId, tx);
        ensureWriter(role);
        const selection = previewRequest.parse(body);
        const input = await context(tx, projectId, channelId, entryId, selection);
        const expiresAt = new Date(Date.now() + 5 * 60_000);
        const { id } = one(
          await tx
            .insert(agentPreviews)
            .values({
              userId,
              sessionId,
              projectId,
              channelId,
              entryId,
              expiresAt,
              ...selection,
            })
            .returning({ id: agentPreviews.id }),
        );
        return agentPreview.parse({
          ...input,
          id,
          expiresAt: expiresAt.toISOString(),
          maximumCost: '0.00',
        });
      },
      { isolationLevel: 'repeatable read' },
    );
  }

  @Post(':id/simulate')
  async simulate(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('entryId') entryId: string,
    @Param('id') id: string,
  ) {
    const { id: userId, sessionId } = await requireUser(req);
    const input = await db.transaction(
      async (tx) => {
        const { projectId, role } = await channelAccess(userId, channelId, tx);
        ensureWriter(role);
        const selection = one(
          await tx
            .select()
            .from(agentPreviews)
            .where(
              and(
                eq(agentPreviews.id, checkId(id)),
                eq(agentPreviews.projectId, projectId),
                eq(agentPreviews.channelId, channelId),
                eq(agentPreviews.entryId, checkId(entryId)),
                eq(agentPreviews.userId, userId),
                eq(agentPreviews.sessionId, sessionId),
                gt(agentPreviews.expiresAt, new Date()),
              ),
            ),
        );
        return context(tx, projectId, channelId, entryId, selection);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return simulate(input);
  }
}
