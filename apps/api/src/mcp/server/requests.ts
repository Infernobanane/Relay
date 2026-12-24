import { randomUUID } from 'node:crypto';
import { and, eq, gt, gte, isNull, sql } from 'drizzle-orm';
import { HttpException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  clientGrants as grants,
  clientRequests as requests,
  jobs,
} from '../../../../../libs/db/schema.ts';
import type { AskRequest } from '../../../../../libs/contracts/clients.ts';
import { units } from '../../../../../libs/contracts/billing.ts';
import { one, conflict } from '../../access/permissions.ts';
import { digest } from '../../identity/auth.ts';
import { db, type Transaction } from '../../database.ts';
import { audit } from '../../orchestration/job-state.ts';
import {
  calculate,
  reserve,
  clientScope,
  lockPeriod,
  lockBook,
  utcMonth,
  BillingError,
} from '../../billing/ledger.ts';
import { activeProfile, principalFilter, inputFor, type Grant, type ClientRequest } from './access.ts';
import type { Principal } from './auth.ts';
import { authority } from './config.ts';

function requestKey(actor: Principal, id: string) {
  return digest(
    JSON.stringify([authority?.issuer, authority?.resource, actor.clientId, actor.subject, id]),
  );
}
export function dailyUsage(tx: Transaction, channelId: string) {
  return tx
    .select({ grantId: requests.clientGrantId, count: sql<number>`count(*)::int` })
    .from(requests)
    .where(
      and(
        eq(requests.channelId, channelId),
        gte(requests.createdAt, sql`date_trunc('day',now(),'UTC')`),
      ),
    )
    .groupBy(requests.clientGrantId);
}
export async function listAgents(actor: Principal) {
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(grants).where(principalFilter(actor)).orderBy(grants.createdAt);
    const agents = [];
    for (const grant of rows) {
      try {
        const p = await activeProfile(tx, grant);
        agents.push({
          agentId: grant.id,
          name: p.name,
          version: p.version,
          model: p.connection.model,
          canInvoke: grant.invoke && actor.scopes.includes('agents:invoke'),
          requiresApproval: p.connection.key !== 'simulation',
        });
      } catch (e) {
        if (!(e instanceof HttpException)) throw e;
      }
    }
    return { agents };
  });
}
export async function enqueue(
  tx: Transaction,
  grant: Grant,
  request: ClientRequest,
  approvedBy?: string,
) {
  const input = inputFor(await activeProfile(tx, grant), request);
  if (
    !grant.invoke ||
    request.deniedAt ||
    (input.profile.connection.key !== 'simulation' && approvedBy !== grant.userId)
  )
    throw new ForbiddenException();
  const job = one(
    await tx
      .insert(jobs)
      .values({
        projectId: grant.projectId,
        channelId: grant.channelId,
        clientRequestId: request.id,
        attempt: 1,
      })
      .returning(),
  );
  await reserve(tx, job, input, request.quote, grant.id);
  await audit(tx, job, 'start', approvedBy ? 'mcp_confirmed' : 'mcp_simulation', approvedBy);
}
export async function askAgent(actor: Principal, data: AskRequest) {
  const key = requestKey(actor, data.requestId);
  const fingerprint = digest(JSON.stringify([data.agentId, data.text]));
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
    const grant = one(
      await tx
        .select()
        .from(grants)
        .where(and(principalFilter(actor), eq(grants.id, data.agentId), eq(grants.invoke, true)))
        .for('update'),
    );
    const profile = await activeProfile(tx, grant);
    const [prior] = await tx
      .select({ fingerprint: requests.fingerprint })
      .from(requests)
      .where(eq(requests.requestKey, key));
    const receipt = { requestId: data.requestId, accepted: true };
    if (prior) {
      if (prior.fingerprint !== fingerprint) conflict();
      return receipt;
    }
    const used = (await dailyUsage(tx, grant.channelId)).find((r) => r.grantId === grant.id)?.count ?? 0;
    if (used >= grant.dailyLimit) throw new HttpException('Daily limit', 429);
    const input = {
      id: randomUUID(),
      prompt: data.text,
      expiresAt: new Date(Math.min(grant.expiresAt.getTime(), actor.expiresAt, Date.now() + 900000)),
    };
    const quote = await calculate(tx, inputFor(profile, input), grant.projectId);
    if (quote.book === 'live') {
      // A proposal holds no money. Approval repeats these checks and atomically
      // reserves all three budgets using the original price and project consent.
      if ((await lockBook(tx, quote.book)).paused) throw new BillingError('BILLING_PAUSED');
      const limit = await lockPeriod(tx, quote.book, utcMonth(), clientScope(grant.id));
      const maximum = units(quote.maximumCost);
      if (
        !limit.limit ||
        !limit.perCall ||
        maximum > units(limit.perCall) ||
        maximum + units(limit.spent) + units(limit.reserved) > units(limit.limit)
      )
        throw new BillingError('BUDGET_EXCEEDED');
    }
    const request = one(
      await tx
        .insert(requests)
        .values({
          ...input,
          clientGrantId: grant.id,
          channelId: grant.channelId,
          requestKey: key,
          fingerprint,
          quote,
        })
        .returning(),
    );
    if (quote.book === 'simulation') await enqueue(tx, grant, request);
    return receipt;
  });
}
export async function getResult(actor: Principal, requestId: string) {
  return db.transaction(async (tx) => {
    const { grant, request, job } = one(
      await tx
        .select({ grant: grants, request: requests, job: jobs })
        .from(requests)
        .innerJoin(grants, eq(grants.id, requests.clientGrantId))
        .leftJoin(jobs, eq(jobs.clientRequestId, requests.id))
        .where(
          and(
            principalFilter(actor),
            eq(requests.requestKey, requestKey(actor, requestId)),
            eq(grants.invoke, true),
          ),
        )
        .for('share', { of: grants }),
    );
    await activeProfile(tx, grant);
    if (request.createdAt.getTime() + 86400000 <= Date.now()) throw new NotFoundException();
    const state =
      job?.state ??
      (request.deniedAt
        ? 'denied'
        : request.expiresAt.getTime() <= Date.now()
          ? 'expired'
          : 'awaiting_approval');
    return { requestId, state, ...(state === 'succeeded' && job?.result ? { text: job.result } : {}) };
  });
}
export const pending = and(
  isNull(requests.deniedAt),
  gt(requests.expiresAt, sql`clock_timestamp()`),
  isNull(jobs.id),
);
