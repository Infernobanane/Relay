import { HttpException } from '@nestjs/common';
import { and, eq, gt, gte, lt, isNotNull, sql } from 'drizzle-orm';
import { toolCalls as calls, toolGrants as grants } from '../../../../libs/db/schema.ts';
import type { CallRequest, Rule } from '../../../../libs/contracts/mcp.ts';
import { db, type Transaction } from '../database.ts';
import { lockChannel } from '../chat/append-message.ts';
import { checkId, one, conflict } from '../access/permissions.ts';
import { authorizeCall, service, source, McpError, revoke, type Actor } from './access.ts';
import { exchange, SchemaChanged, TimedOut } from './client.ts';

export function dailyUsage(store: Transaction | typeof db, channelId: string) {
  return store
    .select({ profileId: grants.profileId, count: sql<number>`count(*)::int` })
    .from(calls)
    .innerJoin(grants, eq(grants.id, calls.grantId))
    .where(and(eq(calls.channelId, channelId), gte(calls.createdAt, sql`date_trunc('day',now(),'UTC')`)))
    .groupBy(grants.profileId);
}
export async function cleanupTools() {
  await db
    .update(calls)
    .set({ body: null })
    .where(and(isNotNull(calls.body), lt(calls.expiresAt, new Date())));
  await db
    .update(calls)
    .set({
      state: 'timeout',
      durationMs: sql`least(2147483647,extract(epoch from (now()-${calls.createdAt}))*1000)::int`,
    })
    .where(and(eq(calls.state, 'running'), lt(calls.createdAt, new Date(Date.now() - 60000))));
}

async function begin(actor: Actor, channelId: string, data: CallRequest) {
  return db.transaction(async (tx) => {
    await lockChannel(tx, checkId(channelId));
    const grant = await authorizeCall(tx, actor, channelId, data);
    const [existing] = await tx
      .select()
      .from(calls)
      .where(and(eq(calls.userId, actor.id), eq(calls.requestId, data.requestId)));
    if (existing) {
      if (
        existing.sessionId !== actor.sessionId ||
        existing.grantId !== grant.id ||
        existing.entryId !== data.entryId ||
        existing.revision !== data.revision ||
        existing.topic !== data.topic ||
        existing.state !== 'succeeded'
      )
        conflict();
      return { existing: source(existing) };
    }
    // Failed attempts count too. Changing the grant cannot reset today's quota.
    const used =
      (await dailyUsage(tx, channelId)).find((r) => r.profileId === grant.profileId)?.count ?? 0;
    if (used >= grant.dailyLimit) throw new McpError('limit');
    const [running] = await tx
      .select({ id: calls.id })
      .from(calls)
      .where(
        and(
          eq(calls.grantId, grant.id),
          eq(calls.state, 'running'),
          gt(calls.createdAt, new Date(Date.now() - 15000)),
        ),
      );
    if (running) conflict();
    const call = one(
      await tx
        .insert(calls)
        .values({
          grantId: grant.id,
          userId: actor.id,
          sessionId: actor.sessionId,
          channelId,
          requestId: data.requestId,
          entryId: data.entryId,
          revision: data.revision,
          topic: data.topic,
          state: 'running',
        })
        .returning(),
    );
    return { call, grant };
  });
}

export async function invoke(actor: Actor, channelId: string, data: CallRequest) {
  const pending = await begin(actor, channelId, data);
  if (pending.existing) return pending.existing;
  const { grant, call } = pending;
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  let result: Rule | undefined;
  try {
    result = await exchange(service().target, grant.timeoutMs, {
      topic: data.topic,
      authorize: async () => {
        await db.transaction((tx) => authorizeCall(tx, actor, channelId, data));
      },
    });
    if (!result) throw new Error();
  } catch (error) {
    const state =
      error instanceof SchemaChanged
        ? 'changed'
        : error instanceof TimedOut
          ? 'timeout'
          : error instanceof HttpException
            ? 'blocked'
            : 'failed';
    await db.transaction(async (tx) => {
      await lockChannel(tx, channelId);
      if (state === 'changed') await revoke(tx, grant.id);
      await tx.update(calls).set({ state, durationMs: elapsed() }).where(eq(calls.id, call.id));
    });
    if (error instanceof HttpException) throw error;
    throw new McpError(state === 'blocked' ? 'failed' : state);
  }
  const value = result;
  const durationMs = elapsed();
  // Nothing from the service is returned or stored until access has been
  // checked again under the same channel lock used to revoke the grant.
  const saved = await db.transaction(async (tx) => {
    await lockChannel(tx, channelId);
    try {
      await authorizeCall(tx, actor, channelId, data);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      await tx.update(calls).set({ state: 'blocked', durationMs }).where(eq(calls.id, call.id));
      return { error };
    }
    const row = one(
      await tx
        .update(calls)
        .set({
          state: 'succeeded',
          durationMs,
          body: value.text,
          sourceRevision: value.revision,
          expiresAt: new Date(Date.now() + 900000),
        })
        .where(and(eq(calls.id, call.id), eq(calls.state, 'running')))
        .returning(),
    );
    return { value: source(row) };
  });
  if (saved.error) throw saved.error;
  return saved.value;
}
