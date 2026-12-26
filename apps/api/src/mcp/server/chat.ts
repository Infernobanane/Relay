import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, eq, gt, gte, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import {
  chatLinks as links,
  messages,
  channels,
  channelMembers,
  members,
  user,
  revisions,
  jobs,
  runSteps,
  agentVersions,
} from '../../../../../libs/db/schema.ts';
import type { readChat, postChat } from '../../../../../libs/contracts/clients.ts';
import { db, type Transaction } from '../../database.ts';
import { conflict, one, visible } from '../../access/permissions.ts';
import { notify } from '../../chat/live.ts';
import { appendMessage, lockChannel } from '../../chat/append-message.ts';
import { authority } from './config.ts';
import { activeOwner } from './access.ts';
import type { Principal } from './auth.ts';

function active() {
  if (!authority) throw new ForbiddenException();
  return and(
    eq(links.issuer, authority.issuer),
    eq(links.resource, authority.resource),
    isNull(links.revokedAt),
    gt(links.expiresAt, sql`clock_timestamp()`),
  );
}
function own(actor: Principal) {
  if (actor.expiresAt <= Date.now()) throw new ForbiddenException();
  return and(active(), eq(links.clientId, actor.clientId), eq(links.subject, actor.subject));
}

// Use the same channel visibility rule as channelAccess, including private channels.
// A channel feed refresh should take one lookup regardless of participant count.
function participants(store: Transaction | typeof db, filter: SQL | undefined) {
  return store
    .select({
      id: links.id,
      name: links.name,
      channel: channels.name,
      dailyLimit: links.dailyLimit,
      expiresAt: links.expiresAt,
    })
    .from(links)
    .innerJoin(user, eq(user.id, links.userId))
    .innerJoin(channels, eq(channels.id, links.channelId))
    .innerJoin(members, and(eq(members.projectId, links.projectId), eq(members.userId, links.userId)))
    .leftJoin(
      channelMembers,
      and(eq(channelMembers.channelId, links.channelId), eq(channelMembers.userId, links.userId)),
    )
    .where(and(filter, visible, eq(members.role, 'lead'), eq(user.owner, true), eq(user.blocked, false)))
    .orderBy(links.createdAt);
}

export async function activeChats(store: Transaction | typeof db, channelId: string) {
  const rows = await participants(store, and(active(), eq(links.channelId, channelId)));
  return rows.map(({ id, name, expiresAt }) => ({ id, name, expiresAt: expiresAt.toISOString() }));
}

export async function listChats(actor: Principal) {
  const rows = await participants(db, own(actor));
  return {
    chats: rows.map((row) => ({
      chatId: row.id,
      channel: row.channel,
      as: row.name,
      canPost: actor.scopes.includes('chat:write'),
      dailyLimit: row.dailyLimit,
      expiresAt: row.expiresAt.toISOString(),
    })),
  };
}
const today = () => gte(messages.createdAt, sql`date_trunc('day',now(),'UTC')`);
export function chatUsage(tx: Transaction, channelId: string) {
  return tx
    .select({ id: messages.chatLinkId, used: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(eq(messages.channelId, channelId), eq(messages.origin, 'mcp'), today()))
    .groupBy(messages.chatLinkId);
}

export async function readMessages(actor: Principal, data: z.infer<typeof readChat>) {
  return db.transaction(async (tx) => {
    const link = one(
      await tx
        .select()
        .from(links)
        .where(and(own(actor), eq(links.id, data.chatId)))
        .for('share'),
    );
    await activeOwner(tx, link);
    // Never return account IDs, attachments, task revisions, profiles or private results.
    const rows = await tx
      .select({
        position: messages.position,
        origin: messages.origin,
        author: sql<string>`coalesce(${links.name},${user.name},${agentVersions.name},'ChatGPT')`,
        text: messages.body,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .leftJoin(links, eq(links.id, messages.chatLinkId))
      .leftJoin(user, eq(user.id, messages.userId))
      .leftJoin(revisions, eq(revisions.messageId, messages.id))
      .leftJoin(jobs, eq(jobs.id, messages.jobId))
      .leftJoin(runSteps, eq(runSteps.id, jobs.stepId))
      .leftJoin(
        agentVersions,
        and(
          eq(agentVersions.profileId, runSteps.profileId),
          eq(agentVersions.version, runSteps.version),
        ),
      )
      .where(
        and(
          eq(messages.channelId, link.channelId),
          isNull(revisions.id),
          ne(messages.body, ''),
          gt(messages.position, Math.max(data.after, link.after)),
        ),
      )
      .orderBy(messages.position)
      .limit(21);
    // Never cut a message in half or skip one when the client fetches the next page.
    const page = [];
    let bytes = 0;
    for (const row of rows) {
      bytes += Buffer.byteLength(JSON.stringify(row));
      if (page.length && (page.length === 20 || bytes > 16 * 1024)) break;
      page.push(row);
    }
    return {
      messages: page.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
      after: page.at(-1)?.position ?? data.after,
      more: rows.length > page.length,
    };
  });
}

export async function postMessage(actor: Principal, data: z.infer<typeof postChat>) {
  const receipt = await db.transaction(async (tx) => {
    const link = one(
      await tx
        .select()
        .from(links)
        .where(and(own(actor), eq(links.id, data.chatId)))
        .for('update'),
    );
    const channel = await lockChannel(tx, link.channelId);
    await activeOwner(tx, link);
    if (actor.expiresAt <= Date.now()) throw new ForbiddenException();
    const [existing] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.chatLinkId, link.id), eq(messages.clientMessageId, data.requestId)));
    if (existing) {
      if (existing.body !== data.text) conflict();
      return existing;
    }
    const count = one(
      await tx
        .select({ used: sql<number>`count(*)::int` })
        .from(messages)
        .where(and(eq(messages.chatLinkId, link.id), today())),
    );
    if (count.used >= link.dailyLimit) throw new HttpException('DAILY_LIMIT', 429);
    return appendMessage(
      tx,
      channel,
      { origin: 'mcp', chatLinkId: link.id, clientMessageId: data.requestId },
      data.text,
    );
  });
  notify(receipt.channelId);
  return { posted: true, position: receipt.position, requestId: data.requestId };
}
