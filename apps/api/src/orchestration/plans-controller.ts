import { automationInfo, changeAutomation, advance } from './automation.ts';
import { checkedCall } from '../mcp/access.ts';
import { loadFiles, verifyBinding } from '../github/access.ts';
import { randomUUID } from 'node:crypto';
import {
  NotFoundException,
  Body,
  Controller,
  Get,
  Post,
  Param,
  Query,
  Req,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  budgetPeriods,
  taskPlans,
  releases,
  messages,
  entries,
  revisions,
  jobs,
  runs,
  runSteps,
  user,
  agentVersions,
} from '../../../../libs/db/schema.ts';
import {
  automationChange,
  savePlan,
  approvePlan,
  planData,
  releaseStep,
  proposeKnowledge,
  knowledgeHits,
  type PlannedStep,
} from '../../../../libs/contracts/plans.ts';
import { channelAccess, ensureLead, ensureWriter, one, conflict } from '../access/permissions.ts';
import { requireUser } from '../identity/auth.ts';
import { db, type Transaction } from '../database.ts';
import { notify, notifyRuns } from '../chat/live.ts';
import { appendMessage, lockChannel } from '../chat/append-message.ts';
import { balance, at, projectScope, utcMonth } from '../billing/ledger.ts';
import { profiles } from './profiles.ts';
import { assign, localProposal } from '../providers/planner.ts';
import {
  taskFor,
  lastPlan,
  progressFor,
  readTexts,
  handoffs,
  costsFor,
  checkPrices,
  blockWaiting,
  findKnowledge,
} from './planning.ts';

function fixedFields(step: PlannedStep) {
  return JSON.stringify([step.key, step.title, step.result, step.criteria, step.test, step.requires]);
}
async function author(tx: Transaction, userId: string, channelId: string) {
  const access = await channelAccess(userId, channelId, tx);
  ensureWriter(access.role);
  return access;
}
async function forChange(tx: Transaction, userId: string, channelId: string, entryId: string) {
  const access = await author(tx, userId, channelId);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${access.projectId}))`);
  const channel = await lockChannel(tx, channelId);
  const { role } = await author(tx, userId, channelId);
  const task = await taskFor(tx, channelId, entryId);
  const previous = await lastPlan(tx, entryId);
  return { role, task, previous, channel };
}
@Controller('api/v1/channels/:channelId')
export class PlansController {
  @Get('knowledge')
  async knowledge(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Query('q') query: unknown,
  ) {
    const person = await requireUser(req);
    const term = z.string().trim().max(120).default('').parse(query);
    return db.transaction(
      async (tx) => {
        await author(tx, person.id, channelId);
        return knowledgeHits.parse(await findKnowledge(tx, channelId, term));
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  @Get('entries/:entryId/plan')
  async view(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('entryId') entryId: string,
  ) {
    const person = await requireUser(req);
    return db.transaction(
      async (tx) => {
        const { projectId, role } = await author(tx, person.id, channelId);
        const task = await taskFor(tx, channelId, entryId);
        const previous = await lastPlan(tx, entryId);
        const current = previous?.revision === task.revision ? previous : null;
        const agents = await profiles(tx, projectId);
        const [proposal] = await tx
          .select({
            value: jobs.suggestion,
            name: agentVersions.name,
            sourceIds: runSteps.sourceIds,
            mcpCallId: runSteps.mcpCallId,
          })
          .from(jobs)
          .innerJoin(runs, eq(jobs.runId, runs.id))
          .innerJoin(runSteps, eq(runSteps.id, jobs.stepId))
          .innerJoin(
            agentVersions,
            and(
              eq(agentVersions.profileId, runSteps.profileId),
              eq(agentVersions.version, runSteps.version),
            ),
          )
          .innerJoin(messages, eq(messages.jobId, jobs.id))
          .where(
            and(
              eq(runs.entryId, entryId),
              eq(runs.revision, task.revision),
              eq(jobs.channelId, channelId),
              eq(jobs.state, 'succeeded'),
              eq(runSteps.propose, true),
              isNotNull(jobs.suggestion),
            ),
          )
          .orderBy(desc(jobs.finishedAt))
          .limit(1);
        const valid =
          proposal &&
          (!proposal.mcpCallId ||
            (await checkedCall(tx, channelId, proposal.mcpCallId).then(
              () => true,
              () => false,
            ))) &&
          (await readTexts(tx, channelId, proposal.sourceIds)
            .then(() => true)
            .catch((e: unknown) => {
              if (e instanceof NotFoundException) return false;
              throw e;
            }));
        const next = assign(
          valid && proposal.value ? proposal.value : localProposal(task.body),
          agents,
          previous?.draft,
        );
        const approvedBy = current?.approvedBy
          ? one(await tx.select({ name: user.name }).from(user).where(eq(user.id, current.approvedBy)))
              .name
          : null;
        const remaining = [];
        if (role === 'lead' && current) {
          for (const book of new Set(current.costs.map((c) => c.book))) {
            const [period] = await tx
              .select()
              .from(budgetPeriods)
              .where(at(book, utcMonth(), projectScope(projectId)));
            remaining.push({ book, amount: period ? (balance(period).available ?? '0') : '0' });
          }
        }
        return planData.parse({
          automation: await automationInfo(tx, task, current),
          remaining,
          revision: task.revision,
          previous: previous?.id ?? null,
          version: current?.version ?? (previous?.version ?? 0) + 1,
          current: current?.draft ?? null,
          approvedBy,
          next,
          proposedBy: valid ? proposal.name : null,
          costs: current?.costs ?? [],
          progress: current ? await progressFor(tx, current.id) : [],
          allowed: agents.map((a) => a.id),
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  @Post('entries/:entryId/plan')
  async save(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('entryId') entryId: string,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req),
      data = savePlan.parse(body);
    await db.transaction(async (tx) => {
      const { task, role, previous } = await forChange(tx, person.id, channelId, entryId);
      if (task.revision !== data.revision || (previous?.id ?? null) !== data.previous) conflict();
      const { draft } = data;
      if (role !== 'lead') {
        if (
          !previous?.approvedBy ||
          previous.revision !== task.revision ||
          draft.goal !== previous.draft.goal ||
          draft.steps.length !== previous.draft.steps.length ||
          draft.steps.some((step, i) => fixedFields(step) !== fixedFields(previous.draft.steps[i]!))
        )
          throw new ForbiddenException();
        if (!draft.steps.some((s, i) => s.profileId !== previous.draft.steps[i]?.profileId)) conflict();
      }
      for (const step of draft.steps) {
        const prior = previous?.draft.steps.find((s) => s.key === step.key);
        if (prior && (prior.manual || step.profileId !== prior.profileId)) step.manual = true;
      }
      const costs = await costsFor(tx, task, draft, await profiles(tx, task.projectId));
      if (previous) await blockWaiting(tx, entryId, previous.revision, previous.id);
      await tx.insert(taskPlans).values({
        channelId,
        entryId,
        revision: task.revision,
        version: (previous?.version ?? 0) + 1,
        draft,
        costs,
        createdBy: person.id,
      });
    });
    notifyRuns(channelId);
    return { ok: true };
  }

  @Post('entries/:entryId/plan/approve')
  async approve(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('entryId') entryId: string,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req),
      data = approvePlan.parse(body);
    await db.transaction(async (tx) => {
      const { task, role, previous } = await forChange(tx, person.id, channelId, entryId);
      ensureLead(role);
      if (
        !previous ||
        previous.id !== data.planId ||
        previous.revision !== task.revision ||
        previous.approvedBy
      )
        conflict();
      checkPrices(
        previous.costs,
        await costsFor(tx, task, previous.draft, await profiles(tx, task.projectId)),
      );
      await tx
        .update(taskPlans)
        .set({ approvedBy: person.id, approvedAt: new Date() })
        .where(eq(taskPlans.id, data.planId));
    });
    notifyRuns(channelId);
    return { ok: true };
  }

  @Post('entries/:entryId/plan/automation')
  async automation(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('entryId') entryId: string,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req);
    const data = automationChange.parse(body);
    await db.transaction(async (tx) => {
      const { role, task, previous } = await forChange(tx, person.id, channelId, entryId);
      ensureLead(role);
      await changeAutomation(tx, task, previous, person, data);
    });
    notifyRuns(channelId);
    return { ok: true };
  }

  @Post('entries/:entryId/plan/release')
  async release(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('entryId') entryId: string,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req),
      data = releaseStep.parse(body);
    const verified = await loadFiles(
      person.id,
      channelId,
      { planId: data.planId, planKey: data.key },
      data.jobId,
    );
    await db.transaction(async (tx) => {
      const { task, previous, role } = await forChange(tx, person.id, channelId, entryId);
      ensureLead(role);
      if (!previous?.approvedBy || previous.id !== data.planId || previous.revision !== task.revision)
        conflict();
      const step = one(previous.draft.steps.filter((s) => s.key === data.key));
      if (step.test !== !!data.evidenceId) throw new BadRequestException();
      if (data.evidenceId && one(await readTexts(tx, channelId, [data.evidenceId])).kind !== 'message')
        throw new BadRequestException();
      const record = one(
        await tx
          .select({
            messageId: messages.id,
            sources: runSteps.sourceIds,
            github: runSteps.github,
            mcpCallId: runSteps.mcpCallId,
          })
          .from(jobs)
          .innerJoin(runSteps, eq(jobs.stepId, runSteps.id))
          .innerJoin(messages, eq(messages.jobId, jobs.id))
          .where(
            and(
              eq(runSteps.planId, data.planId),
              eq(runSteps.planKey, data.key),
              eq(jobs.id, data.jobId),
              eq(messages.channelId, channelId),
              eq(jobs.state, 'succeeded'),
            ),
          ),
      );
      await handoffs(tx, previous, data.key, verified);
      if (record.mcpCallId) await checkedCall(tx, channelId, record.mcpCallId);
      if (record.github) await verifyBinding(tx, channelId, record.github, verified);
      await readTexts(tx, channelId, record.sources);
      await tx.insert(releases).values({
        planId: data.planId,
        key: data.key,
        jobId: data.jobId,
        messageId: record.messageId,
        approvedBy: person.id,
        evidenceId: data.evidenceId,
      });
      await advance(tx, task.projectId, previous.id);
    });
    notifyRuns(channelId);
    return { ok: true };
  }

  @Post('entries/:entryId/plan/knowledge')
  async propose(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('entryId') entryId: string,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req),
      data = proposeKnowledge.parse(body);
    const verified = await loadFiles(
      person.id,
      channelId,
      { planId: data.planId, planKey: data.key },
      'released',
    );
    await db.transaction(async (tx) => {
      const { task, previous, channel } = await forChange(tx, person.id, channelId, entryId);
      if (!previous?.approvedBy || previous.id !== data.planId || previous.revision !== task.revision)
        conflict();
      const match = and(eq(releases.planId, data.planId), eq(releases.key, data.key));
      const source = one(
        await tx
          .select({
            body: messages.body,
            already: releases.knowledgeId,
            sources: runSteps.sourceIds,
            github: runSteps.github,
            mcpCallId: runSteps.mcpCallId,
            name: agentVersions.name,
          })
          .from(releases)
          .innerJoin(messages, eq(messages.id, releases.messageId))
          .innerJoin(jobs, eq(jobs.id, releases.jobId))
          .innerJoin(runSteps, eq(runSteps.id, jobs.stepId))
          .innerJoin(
            agentVersions,
            and(
              eq(agentVersions.profileId, runSteps.profileId),
              eq(agentVersions.version, runSteps.version),
            ),
          )
          .where(match),
      );
      if (source.already) conflict();
      await handoffs(tx, previous, data.key, verified);
      if (source.mcpCallId) await checkedCall(tx, channelId, source.mcpCallId);
      if (source.github) await verifyBinding(tx, channelId, source.github, verified);
      await readTexts(tx, channelId, source.sources);
      const text =
        'Vorschlag von ' +
        source.name +
        ' · Plan ' +
        previous.version +
        ' · ' +
        data.key +
        '\n' +
        source.body;
      if (text.length > 10000) throw new BadRequestException();
      const message = await appendMessage(
        tx,
        channel,
        { origin: 'human', userId: person.id, clientMessageId: randomUUID() },
        text,
      );
      const entry = one(
        await tx
          .insert(entries)
          .values({ projectId: task.projectId, channelId, userId: person.id, kind: 'knowledge' })
          .returning(),
      );
      await tx
        .insert(revisions)
        .values({ entryId: entry.id, messageId: message.id, revision: 1, channelId });
      await tx.update(releases).set({ knowledgeId: entry.id }).where(match);
    });
    notify(channelId);
    notifyRuns(channelId);
    return { ok: true };
  }
}
