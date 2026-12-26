import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import { and, desc, eq, gt, isNull, lte, ne, sql } from 'drizzle-orm';
import {
  desktops as devices,
  messages,
  session,
  user,
  chatLinks,
  revisions,
  agentVersions,
  runSteps,
  jobs,
} from '../../../../libs/db/schema.ts';
import { desktopFeed, type Work, type DesktopTurn } from '../../../../libs/contracts/desktop.ts';
import { db, type Transaction } from '../database.ts';
import { channelAccess, ensureLead, one, conflict } from '../access/permissions.ts';

export type Device = typeof devices.$inferSelect;
export const current = (channelId: string) =>
  and(eq(devices.channelId, channelId), isNull(devices.revokedAt));
export const online = (row: Device) => Date.now() - row.seenAt.getTime() < 20000;
export const expired = (row: Device) =>
  row.turn &&
  (row.turn.deadline <= Date.now() || (!!row.turn.lease && Date.now() - row.seenAt.getTime() > 35000));
export async function allowed(tx: Transaction, actor: string, channelId: string) {
  const who = one(
    await tx.select({ owner: user.owner, blocked: user.blocked }).from(user).where(eq(user.id, actor)),
  );
  if (!who.owner || who.blocked) throw new ForbiddenException();
  const channel = await channelAccess(actor, channelId, tx);
  ensureLead(channel.role);
  return channel;
}
export async function activeSession(tx: Transaction, userId: string, id: string) {
  return (
    (
      await tx
        .select({ id: session.id })
        .from(session)
        .where(
          and(
            eq(session.id, id),
            eq(session.userId, userId),
            gt(session.expiresAt, sql`clock_timestamp()`),
          ),
        )
    ).length === 1
  );
}

// The caller holds the channel lock. Only a deliberate human chat post can start a turn.
export async function queue(
  tx: Transaction,
  person: { id: string; sessionId: string },
  channelId: string,
  id: string,
  position: number,
) {
  await allowed(tx, person.id, channelId);
  const row = one(
    await tx
      .select()
      .from(devices)
      .where(and(current(channelId), eq(devices.id, id), eq(devices.userId, person.id)))
      .for('update'),
  );
  if (!row.model || (row.turn && !expired(row))) conflict();
  const turn: DesktopTurn = {
    id: randomUUID(),
    sessionId: person.sessionId,
    position,
    deadline: Date.now() + 10 * 60000,
    text: '',
    calls: [],
  };
  await tx.update(devices).set({ turn, error: null }).where(eq(devices.id, id));
}

export async function publicState(channelId: string, userId: string) {
  const [row] = await db.select().from(devices).where(current(channelId));
  if (!row?.model) return null;
  const control = row.userId === userId;
  const turn = expired(row) ? null : row.turn;
  const request = turn?.pending;
  const tool = row.inventory.tools.find((t) => t.id === request?.tool);
  return desktopFeed.parse({
    id: row.id,
    model: row.model,
    control,
    online: online(row),
    error: expired(row) ? 'timeout' : row.error,
    turn: turn
      ? {
          id: turn.id,
          text: turn.text,
          calls: turn.calls,
          phase: !turn.lease ? 'waiting' : request ? 'approval' : turn.calls.length ? 'tool' : 'writing',
          pending:
            control && request && tool && !turn.decision
              ? { ...request, name: tool.server + ' · ' + tool.name }
              : undefined,
        }
      : null,
  });
}

// Rebuild a bounded transcript on demand, even after a restart. No attachments,
// task/knowledge revisions, device credentials or internal account IDs leave Relay.
export async function transcript(
  tx: Transaction,
  row: Device,
  turn: DesktopTurn,
): Promise<Work['context']> {
  const rows = await tx
    .select({
      position: messages.position,
      author: sql<string>`coalesce(${user.name},${chatLinks.name},${agentVersions.name},'ChatGPT')`,
      own: messages.desktopId,
      authorId: messages.userId,
      body: messages.body,
    })
    .from(messages)
    .leftJoin(user, eq(user.id, messages.userId))
    .leftJoin(chatLinks, eq(chatLinks.id, messages.chatLinkId))
    .leftJoin(revisions, eq(revisions.messageId, messages.id))
    .leftJoin(jobs, eq(jobs.id, messages.jobId))
    .leftJoin(runSteps, eq(runSteps.id, jobs.stepId))
    .leftJoin(
      agentVersions,
      and(eq(agentVersions.profileId, runSteps.profileId), eq(agentVersions.version, runSteps.version)),
    )
    .where(
      and(
        eq(messages.channelId, row.channelId),
        gt(messages.position, row.after),
        lte(messages.position, turn.position),
        isNull(revisions.id),
        ne(messages.body, ''),
      ),
    )
    .orderBy(desc(messages.position))
    .limit(100);
  if (rows[0]?.position !== turn.position || rows[0].authorId !== row.userId) conflict();
  const context: Work['context'] = [];
  let remaining = 40000;
  for (const entry of rows) {
    const assistant = entry.own === row.id;
    const content =
      assistant || entry.position === turn.position
        ? entry.body
        : JSON.stringify({ source: 'channel', author: entry.author, text: entry.body });
    if (content.length > remaining) break;
    context.unshift({ role: assistant ? 'assistant' : 'user', content });
    remaining -= content.length;
  }
  return context;
}
