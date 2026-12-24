import {
  Body,
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Req,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  clientGrants as grants,
  clientRequests as requests,
  jobs,
  budgetPeriods as periods,
  agentVersions,
} from '../../../../../libs/db/schema.ts';
import { clientsStatus, grantRequest, decision } from '../../../../../libs/contracts/clients.ts';
import { units } from '../../../../../libs/contracts/billing.ts';
import { channelAccess, checkId, one, ensureLead, conflict } from '../../access/permissions.ts';
import { requireUser } from '../../identity/auth.ts';
import { db, type Transaction } from '../../database.ts';
import { profiles } from '../../orchestration/profiles.ts';
import { finish } from '../../orchestration/job-state.ts';
import { clientScope, utcMonth, balance } from '../../billing/ledger.ts';
import { serverInfo } from './config.ts';
import { isCurrent } from './access.ts';
import { dailyUsage, pending, enqueue } from './requests.ts';

async function lead(tx: Transaction, actorId: string, channelId: string) {
  const role = await channelAccess(actorId, channelId, tx);
  ensureLead(role.role);
  return role.projectId;
}
@Controller('api/v1/channels/:channelId/mcp-clients')
export class ClientController {
  @Get()
  async status(@Req() req: Request, @Param('channelId') channelId: string) {
    const person = await requireUser(req);
    return db.transaction(async (tx) => {
      const projectId = await lead(tx, person.id, channelId);
      const agents = await profiles(tx, projectId);
      const counts = await dailyUsage(tx, channelId);
      const rows = await tx
        .select({ grant: grants, profile: agentVersions, period: periods })
        .from(grants)
        .innerJoin(
          agentVersions,
          and(eq(agentVersions.profileId, grants.profileId), eq(agentVersions.version, grants.version)),
        )
        .leftJoin(
          periods,
          and(eq(periods.month, utcMonth()), eq(periods.scope, sql`'mcp:' || ${grants.id}::text`)),
        )
        .where(and(eq(grants.channelId, channelId), isNull(grants.revokedAt)))
        .orderBy(desc(grants.createdAt));
      const list = rows.map(({ grant: g, profile, period }) => ({
        ...g,
        name: profile.name,
        provider: profile.connection,
        expiresAt: g.expiresAt.toISOString(),
        active: isCurrent(g) && agents.some((a) => a.id === g.profileId && a.version === g.version),
        used: counts.find((c) => c.grantId === g.id)?.count ?? 0,
        balance: period ? balance(period) : null,
      }));
      const waiting = person.owner
        ? await tx
            .select({ request: requests })
            .from(requests)
            .innerJoin(grants, eq(grants.id, requests.clientGrantId))
            .leftJoin(jobs, eq(jobs.clientRequestId, requests.id))
            .where(
              and(
                pending,
                eq(grants.userId, person.id),
                eq(requests.channelId, channelId),
                isNull(grants.revokedAt),
              ),
            )
            .orderBy(requests.createdAt)
            .limit(50)
        : [];
      return clientsStatus.parse({
        server: serverInfo,
        grants: list,
        pending: waiting.flatMap(({ request: r }) => {
          const g = list.find((v) => v.id === r.clientGrantId && v.active);
          const agent = agents.find((a) => a.id === g?.profileId);
          if (!agent || !r.prompt || r.quote.book !== 'live') return [];
          return [
            {
              id: r.id,
              grantId: r.clientGrantId,
              text: r.prompt,
              instructions: agent.instructions,
              model: r.quote.model,
              provider: r.quote.provider,
              maximum: r.quote.maximumCost,
              priceId: r.quote.priceId,
              expiresAt: r.expiresAt.toISOString(),
            },
          ];
        }),
      });
    });
  }
  @Post()
  async register(@Req() req: Request, @Param('channelId') channelId: string, @Body() body: unknown) {
    const person = await requireUser(req);
    if (!person.owner) throw new ForbiddenException();
    const data = grantRequest.parse(body);
    if (!serverInfo || data.issuer !== serverInfo.issuer || data.resource !== serverInfo.resource)
      conflict();
    await db.transaction(async (tx) => {
      const projectId = await lead(tx, person.id, channelId);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${projectId}))`);
      const profile = one(
        (await profiles(tx, projectId)).filter(
          (a) => a.id === data.profileId && a.version === data.version,
        ),
      );
      const live = profile.connection.key !== 'simulation';
      if (
        units(data.perCall) > units(data.budget) ||
        ((!data.invoke || !live) && units(data.budget) > 0n)
      )
        throw new BadRequestException();
      const now = new Date();
      const expiresAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      const grant = one(
        await tx
          .insert(grants)
          .values({
            projectId,
            channelId,
            userId: person.id,
            issuer: data.issuer,
            resource: data.resource,
            profileId: profile.id,
            version: profile.version,
            clientId: data.clientId,
            subject: data.subject,
            invoke: data.invoke,
            dailyLimit: data.dailyLimit,
            expiresAt,
          })
          .returning(),
      );
      if (grant.invoke)
        await tx.insert(periods).values({
          scope: clientScope(grant.id),
          month: utcMonth(now),
          book: live ? 'live' : 'simulation',
          limit: data.budget,
          perCall: data.perCall,
        });
    });
    return { ok: true };
  }
  @Patch(':id')
  async revoke(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req);
    z.strictObject({ revoke: z.literal(true) }).parse(body);
    await db.transaction(async (tx) => {
      await lead(tx, person.id, channelId);
      one(
        await tx
          .update(grants)
          .set({ revokedAt: new Date() })
          .where(
            and(eq(grants.id, checkId(id)), eq(grants.channelId, channelId), isNull(grants.revokedAt)),
          )
          .returning(),
      );
      const ids = tx.select({ id: requests.id }).from(requests).where(eq(requests.clientGrantId, id));
      // A worker holding a job lock will recheck the revoked grant itself.
      const waiting = await tx
        .select()
        .from(jobs)
        .where(and(inArray(jobs.clientRequestId, ids), inArray(jobs.state, ['queued', 'claimed'])))
        .for('update', { skipLocked: true });
      for (const job of waiting) await finish(tx, job, 'blocked', 'mcp_revoked', person.id);
      await tx.update(requests).set({ prompt: null }).where(eq(requests.clientGrantId, id));
      await tx
        .update(jobs)
        .set({ result: null })
        .where(and(inArray(jobs.clientRequestId, ids), eq(jobs.state, 'succeeded')));
    });
    return { ok: true };
  }
  @Post('requests/:id')
  async review(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req);
    if (!person.owner) throw new ForbiddenException();
    const data = decision.parse(body);
    await db.transaction(async (tx) => {
      const projectId = await lead(tx, person.id, channelId);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${projectId}))`);
      const { grant, request } = one(
        await tx
          .select({ grant: grants, request: requests })
          .from(requests)
          .innerJoin(grants, eq(grants.id, requests.clientGrantId))
          .leftJoin(jobs, eq(jobs.clientRequestId, requests.id))
          .where(
            and(
              pending,
              eq(requests.channelId, channelId),
              eq(requests.id, checkId(id)),
              eq(grants.userId, person.id),
              isNull(grants.revokedAt),
            ),
          )
          .for('update', { of: [grants, requests] }),
      );
      if (!request.prompt || request.quote.book !== 'live') throw new NotFoundException();
      if (data.action === 'deny') {
        await tx.update(requests).set({ deniedAt: new Date(), prompt: null }).where(eq(requests.id, id));
        return;
      }
      if (
        data.confirmProvider !== request.quote.provider ||
        data.priceId !== request.quote.priceId ||
        data.maximum !== request.quote.maximumCost
      )
        conflict();
      await enqueue(tx, grant, request, person.id);
    });
    return { ok: true };
  }
}
export async function expireRequests() {
  await db
    .update(requests)
    .set({ prompt: null })
    .where(and(lt(requests.expiresAt, new Date()), sql`${requests.prompt} is not null`));
  const stale = db
    .select({ id: requests.id })
    .from(requests)
    .where(lt(requests.createdAt, new Date(Date.now() - 86400000)));
  await db
    .update(jobs)
    .set({ result: null })
    .where(and(inArray(jobs.clientRequestId, stale), sql`${jobs.result} is not null`));
}
