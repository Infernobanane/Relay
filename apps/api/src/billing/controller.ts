import { randomUUID } from 'node:crypto';
import { notifyAgents } from '../chat/live.ts';
import { readSecret } from '../identity/secrets.ts';
import { grant, keyVersion } from '../providers/connection.ts';
import {
  catalog,
  liveProvider,
  providerStatus,
  openAiModel,
  openAiModels,
  type Provider,
} from '../../../../libs/contracts/providers.ts';
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  book,
  month,
  tariff,
  liveTariff,
  adjustment,
  budgetEdit,
  usage,
  units,
  decimal,
} from '../../../../libs/contracts/billing.ts';
import { id } from '../../../../libs/contracts/relay.ts';
import {
  billingControls,
  projectConnections,
  providerConnections,
  priceVersions as prices,
  budgetPeriods as periods,
  reservations as holds,
  jobs,
  runs,
  entries,
  revisions,
  messages,
} from '../../../../libs/db/schema.ts';
import { requireUser } from '../identity/auth.ts';
import { db } from '../database.ts';
import {
  channelAccess,
  checkId,
  ensureLead,
  ensureWriter,
  one,
  projectRole,
  conflict,
} from '../access/permissions.ts';
import {
  activePrice,
  asPrice,
  utcMonth,
  lockBook,
  lockPeriod,
  balance,
  at,
  taskScope,
  projectScope,
  empty,
  reconcile,
} from './ledger.ts';

const range = z.strictObject({
  provider: liveProvider.optional(),
  openaiModel: openAiModel.optional(),
  book,
  month: month.optional(),
  channelId: id,
});
async function owner(req: Request) {
  const person = await requireUser(req);
  if (!person.owner) throw new ForbiddenException();
  return person;
}
@Controller('api/v1')
export class BillingController {
  @Get('billing/alerts')
  async alerts(@Req() req: Request) {
    await owner(req);
    return db
      .select({ book: billingControls.book })
      .from(billingControls)
      .where(eq(billingControls.paused, true));
  }

  @Get(['projects/:projectId/openai', 'projects/:projectId/providers/:provider'])
  async status(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Param('provider') key?: string,
  ) {
    const provider = liveProvider.parse(key ?? 'openai');
    const person = await requireUser(req);
    return db.transaction(async (tx) => {
      ensureLead(await projectRole(person.id, projectId, tx));
      const version = await keyVersion(tx, provider);
      const models =
        provider === 'openai' && version
          ? (
              await tx
                .select({ model: prices.model })
                .from(prices)
                .where(
                  and(
                    eq(prices.book, 'live'),
                    eq(prices.provider, provider),
                    eq(prices.keyVersion, version),
                    isNull(prices.retiredAt),
                    sql`${prices.validFrom} <= now() and ${prices.validUntil} > now()`,
                  ),
                )
                .orderBy(prices.model)
            ).map((p) => p.model)
          : [];
      return providerStatus.parse({
        ...(models.some((m) => m !== catalog.openai.model) ? { models } : {}),
        configured: !!version,
        priced: !!(await activePrice(tx, 'live', provider)),
        enabled: !!(await grant(tx, projectId, provider)),
      });
    });
  }

  @Patch(['projects/:projectId/openai', 'projects/:projectId/providers/:provider'])
  async approve(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Body() body: unknown,
    @Param('provider') key?: string,
  ) {
    const person = await owner(req);
    const { enabled } = z.strictObject({ enabled: z.boolean() }).parse(body);
    const connection = liveProvider.parse(key ?? 'openai');
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${checkId(projectId)}))`);
      ensureLead(await projectRole(person.id, projectId, tx));
      await lockBook(tx, 'live');
      if (enabled && !(await activePrice(tx, 'live', connection))) throw new BadRequestException();
      await tx.insert(providerConnections).values({ key: connection }).onConflictDoNothing();
      await tx
        .insert(projectConnections)
        .values({ projectId, connection, enabled })
        .onConflictDoUpdate({
          target: [projectConnections.projectId, projectConnections.connection],
          set: { enabled, grantId: randomUUID() },
        });
    });
    notifyAgents(projectId);
    return { ok: true };
  }

  @Patch('billing/simulation')
  simulation(@Req() req: Request, @Body() body: unknown) {
    return this.price(req, body, 'simulation');
  }

  @Patch(['billing/openai', 'billing/providers/:provider'])
  live(@Req() req: Request, @Body() body: unknown, @Param('provider') key?: string) {
    return this.price(req, body, liveProvider.parse(key ?? 'openai'));
  }

  private async price(req: Request, body: unknown, provider: Provider) {
    const actor = await owner(req);
    const live = provider !== 'simulation';
    const ledger = live ? 'live' : 'simulation';
    if (provider === 'mcp') throw new BadRequestException();
    const {
      projectId,
      openaiModel: requested,
      ...rates
    } = z
      .object({ projectId: id.optional(), openaiModel: openAiModel.optional() })
      .passthrough()
      .parse(body);
    if (requested && provider !== 'openai') throw new BadRequestException();
    const model = requested ?? catalog[provider].model;
    const data = live ? liveTariff.parse(rates) : tariff.parse(body);
    const validUntil = new Date(data.validUntil);
    if (validUntil <= new Date()) throw new BadRequestException();
    await db.transaction(async (tx) => {
      if (projectId) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${projectId}))`);
        ensureLead(await projectRole(actor.id, projectId, tx));
      }
      await lockBook(tx, ledger);
      const version = live ? await keyVersion(tx, provider) : 'local';
      if (!version) throw new BadRequestException();
      if (
        requested &&
        requested !== catalog.openai.model &&
        !(await activePrice(tx, 'live', 'openai', requested)) &&
        !(await readSecret(tx, 'api:models:' + version, openAiModels))?.includes(requested)
      )
        throw new BadRequestException();
      await tx
        .update(prices)
        .set({ retiredAt: new Date() })
        .where(
          and(
            eq(prices.book, ledger),
            eq(prices.provider, provider),
            eq(prices.model, model),
            isNull(prices.retiredAt),
          ),
        );
      await tx.insert(prices).values({
        ...data,
        book: ledger,
        provider,
        model,
        source: catalog[provider].pricing,
        validUntil,
        maxOutput: catalog[provider].maxOutput,
        keyVersion: version,
      });
      if (projectId) {
        await tx.insert(providerConnections).values({ key: provider }).onConflictDoNothing();
        // An explicitly revoked grant always stays revoked.
        await tx
          .insert(projectConnections)
          .values({ projectId, connection: provider })
          .onConflictDoNothing();
      }
    });
    if (projectId) notifyAgents(projectId);
    return { ok: true };
  }

  @Patch('billing/resume')
  async resume(@Req() req: Request, @Body() body: unknown) {
    await owner(req);
    const data = z.strictObject({ book, confirm: z.literal(true) }).parse(body);
    await db
      .update(billingControls)
      .set({ paused: false, updatedAt: new Date() })
      .where(eq(billingControls.book, data.book));
    return { ok: true };
  }

  @Post('billing/reconcile')
  async adjust(@Req() req: Request, @Body() body: unknown) {
    const actor = await owner(req);
    const data = adjustment.parse(body);
    await db.transaction((tx) => reconcile(tx, data, actor.id));
    return { ok: true };
  }

  @Patch('projects/:projectId/budgets')
  async edit(@Req() req: Request, @Param('projectId') projectId: string, @Body() body: unknown) {
    const person = await requireUser(req);
    const data = budgetEdit.parse(body);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${checkId(projectId)}))`);
      ensureLead(await projectRole(person.id, projectId, tx));
      if (data.month !== utcMonth()) conflict();
      let scope = 'instance';
      if (data.entryId) {
        const task = one(
          await tx
            .select({ channelId: entries.channelId })
            .from(entries)
            .where(
              and(
                eq(entries.id, data.entryId),
                eq(entries.kind, 'task'),
                eq(entries.projectId, projectId),
              ),
            ),
        );
        ensureLead((await channelAccess(person.id, task.channelId, tx)).role);
        scope = taskScope(data.entryId);
      } else if (data.scope === 'project') scope = projectScope(projectId);
      else if (!person.owner) throw new ForbiddenException();
      await lockBook(tx, data.book);
      const old = await lockPeriod(tx, data.book, data.month, scope);
      if (
        !person.owner &&
        data.scope === 'project' &&
        (units(data.limit ?? '0') > units(old.limit ?? '0') ||
          (old.perCall !== null && (data.perCall === null || units(data.perCall) > units(old.perCall))))
      )
        throw new ForbiddenException();
      await tx
        .update(periods)
        .set({ limit: data.limit, perCall: data.perCall })
        .where(at(data.book, data.month, scope));
    });
    return { ok: true };
  }

  @Get('projects/:projectId/usage')
  async report(@Req() req: Request, @Param('projectId') projectId: string, @Query() query: unknown) {
    const person = await requireUser(req);
    const data = range.parse(query);
    const period = data.month ?? utcMonth();
    const ledger = data.book;
    return db.transaction(
      async (tx) => {
        const access = await channelAccess(person.id, data.channelId, tx);
        if (access.projectId !== projectId) throw new ForbiddenException();
        ensureWriter(access.role);
        const lead = access.role === 'lead';
        const tasks = await tx
          .select({ id: entries.id, title: messages.body })
          .from(entries)
          .innerJoin(
            revisions,
            and(eq(revisions.entryId, entries.id), eq(revisions.revision, entries.revision)),
          )
          .innerJoin(messages, eq(messages.id, revisions.messageId))
          .where(and(eq(entries.channelId, data.channelId), eq(entries.kind, 'task')))
          .orderBy(desc(entries.createdAt));
        const scopes = ['instance', projectScope(projectId), ...tasks.map((task) => taskScope(task.id))];
        const totals = await tx
          .select()
          .from(periods)
          .where(
            and(eq(periods.month, period), eq(periods.book, ledger), inArray(periods.scope, scopes)),
          );
        const byScope = new Map(totals.map((row) => [row.scope, row]));
        const value = (scope: string) => balance(byScope.get(scope) ?? empty(scope));
        const where = and(eq(holds.month, period), eq(holds.book, ledger));
        const own = await tx
          .select({ id: holds.entryId, amount: sql<string>`coalesce(sum(${holds.actual}),0)::text` })
          .from(holds)
          .innerJoin(jobs, eq(jobs.id, holds.jobId))
          .innerJoin(runs, and(eq(runs.id, jobs.runId), eq(runs.userId, person.id)))
          .where(and(where, eq(runs.channelId, data.channelId)))
          .groupBy(holds.entryId);
        const personal = new Map(own.map((row) => [row.id, row.amount]));
        const providers = lead
          ? await tx
              .select({
                provider: prices.provider,
                model: prices.model,
                calls: sql<number>`count(*)::int`,
                spent: sql<string>`coalesce(sum(${holds.actual}),0)::text`,
                reserved: sql<string>`coalesce(sum(${holds.maximum}) filter (where ${holds.state} in ('held','unknown')),0)::text`,
                unknown: sql<number>`(count(*) filter (where ${holds.state}='unknown'))::int`,
              })
              .from(holds)
              .innerJoin(prices, eq(prices.id, holds.priceId))
              .where(and(where, person.owner ? undefined : eq(holds.projectId, projectId)))
              .groupBy(prices.provider, prices.model)
          : [];
        const calls = person.owner
          ? await tx
              .select({
                jobId: holds.jobId,
                model: prices.model,
                state: holds.state,
                maximum: holds.maximum,
                actual: holds.actual,
                inputTokens: holds.inputTokens,
                cachedTokens: holds.cachedTokens,
                outputTokens: holds.outputTokens,
                createdAt: holds.createdAt,
                providerId: holds.providerId,
              })
              .from(holds)
              .innerJoin(prices, eq(prices.id, holds.priceId))
              .where(where)
              .orderBy(desc(holds.createdAt))
          : [];
        const active = await activePrice(
          tx,
          ledger,
          data.provider,
          ledger === 'live' && (data.provider ?? 'openai') === 'openai'
            ? (data.openaiModel ?? catalog.openai.model)
            : undefined,
        );
        const control = one(
          await tx.select().from(billingControls).where(eq(billingControls.book, ledger)),
        );
        return usage.parse({
          book: ledger,
          month: period,
          current: utcMonth(),
          paused: control.paused,
          price: active ? asPrice(active) : null,
          instance: person.owner ? value('instance') : null,
          project: lead ? value(projectScope(projectId)) : null,
          tasks: tasks.map((task) => ({
            ...task,
            balance: lead ? value(taskScope(task.id)) : null,
            available: value(taskScope(task.id)).available,
            own: decimal(units(personal.get(task.id) ?? '0')),
          })),
          providers,
          calls: calls.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })),
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
