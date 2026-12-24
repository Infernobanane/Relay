import { previewFiles, pinKey } from '../github/access.ts';
import type { GithubPin } from '../../../../libs/contracts/github.ts';
import {
  Body,
  ForbiddenException,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Patch,
  BadRequestException,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { id } from '../../../../libs/contracts/relay.ts';
import { review, isPending, prepareRun, startStep, stopRun } from '../../../../libs/contracts/runs.ts';
import {
  taskPlans,
  answerReviews,
  agentVersions,
  auditEvents,
  jobs,
  jobRequests,
  reservations,
  messages,
  runs,
  runSteps,
  user,
} from '../../../../libs/db/schema.ts';
import {
  channelAccess,
  checkId,
  conflict,
  ensureLead,
  ensureWriter,
  one,
} from '../access/permissions.ts';
import { db, type Transaction } from '../database.ts';
import { digest, requireUser } from '../identity/auth.ts';
import { notifyRuns } from '../chat/live.ts';
import { currentPreview } from './context.ts';
import { audit, finish, receiptFor } from './job-state.ts';
import { abortLocal } from './worker.ts';
import { lockChannel } from '../chat/append-message.ts';
import { checkAvailable, stepName } from './planning.ts';
import { guardManualStart } from './automation.ts';
import { reserve } from '../billing/ledger.ts';

function fingerprint(selection: {
  profileId: string;
  version: number;
  sourceIds: string[];
  github: GithubPin | null;
  mcpCallId: string | null;
  planId: string | null;
  planKey: string | null;
  propose: boolean;
}) {
  return digest(
    JSON.stringify([
      selection.profileId,
      selection.version,
      selection.sourceIds,
      ...(selection.mcpCallId ? ['mcp', selection.mcpCallId] : []),
      ...(selection.github ? [pinKey(selection.github)] : []),
      ...(selection.propose
        ? ['proposal']
        : selection.planId
          ? [selection.planId, selection.planKey]
          : []),
    ]),
  );
}

async function latest(tx: Transaction, stepId: string) {
  const [last] = await tx
    .select()
    .from(jobs)
    .where(eq(jobs.stepId, stepId))
    .orderBy(desc(jobs.attempt))
    .limit(1);
  return last;
}

@Controller('api/v1')
export class RunsController {
  @Post('channels/:channelId/runs')
  async prepare(@Req() req: Request, @Param('channelId') channelId: string, @Body() body: unknown) {
    const person = await requireUser(req);
    const { previewId } = prepareRun.parse(body);
    const verified = await previewFiles(person, previewId, channelId);
    return db.transaction(async (tx) => {
      const { projectId, role } = await channelAccess(person.id, channelId, tx);
      ensureWriter(role);
      const { selection, input } = await currentPreview(
        tx,
        person,
        channelId,
        previewId,
        undefined,
        verified,
      );
      const { entryId, revision, profileId, version, sourceIds, planId, planKey, propose } = selection;
      const handoffIds = input.sources
        .filter((source) => source.kind === 'handoff')
        .map((source) => source.id);
      const hash = fingerprint(selection);
      const userId = person.id;
      // Concurrent preparations from multiple tabs converge on the first step.
      await tx
        .insert(runs)
        .values({ projectId, channelId, entryId, revision, userId, fingerprint: hash })
        .onConflictDoNothing();
      const run = one(
        await tx
          .select()
          .from(runs)
          .where(
            and(
              eq(runs.entryId, entryId),
              eq(runs.revision, revision),
              eq(runs.userId, userId),
              eq(runs.fingerprint, hash),
            ),
          ),
      );
      const runId = run.id;
      await tx
        .insert(runSteps)
        .values({
          projectId,
          channelId,
          runId,
          position: 1,
          profileId,
          version,
          sourceIds,
          planId,
          planKey,
          propose,
          handoffIds,
          github: selection.github,
          mcpCallId: selection.mcpCallId,
        })
        .onConflictDoNothing();
      const step = one(
        await tx
          .select()
          .from(runSteps)
          .where(and(eq(runSteps.runId, runId), eq(runSteps.position, 1))),
      );
      const last = await latest(tx, step.id);
      return {
        runId,
        stepId: step.id,
        planVersion: run.planVersion,
        latest: last ? receiptFor(last) : null,
      };
    });
  }

  @Post('runs/:runId/steps/:stepId/start')
  @HttpCode(202)
  async start(
    @Req() req: Request,
    @Param('runId') runId: string,
    @Param('stepId') stepId: string,
    @Headers('idempotency-key') header: unknown,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req);
    const userId = person.id;
    const key = id.toLowerCase().parse(header);
    const data = startStep.parse(body);
    const consent = data.confirmOpenAI ? 'openai' : data.confirmProvider;
    const requestHash = digest(
      JSON.stringify([
        checkId(runId),
        checkId(stepId),
        data.previewId,
        data.planVersion,
        data.attempt,
        // Keep the original fingerprint for requests from pre-R03 clients.
        ...(data.publishToChannel ? ['publish'] : []),
        ...(consent ? [consent] : []),
      ]),
    );
    // A retry with an accepted key can still return its receipt during a GitHub outage.
    const proof = await previewFiles(person, data.previewId).then(
      (verified) => ({ verified }),
      (error: unknown) => ({ error }),
    );
    const job = await db.transaction(async (tx) => {
      // Serialize reuse of a key across runs, then attempts on a specific plan.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId + ':' + key}))`);
      const run = one(
        await tx
          .select()
          .from(runs)
          .where(and(eq(runs.id, runId), eq(runs.userId, userId)))
          .for('update'),
      );
      ensureWriter((await channelAccess(userId, run.channelId, tx)).role);
      const [previous] = await tx
        .select()
        .from(jobRequests)
        .where(and(eq(jobRequests.userId, userId), eq(jobRequests.key, key)));
      if (previous) {
        if (previous.fingerprint !== requestHash) conflict();
        return one(await tx.select().from(jobs).where(eq(jobs.id, previous.jobId)));
      }

      if ('error' in proof) throw proof.error;
      const { verified } = proof;
      const step = one(
        await tx
          .select()
          .from(runSteps)
          .where(and(eq(runSteps.runId, run.id), eq(runSteps.id, stepId))),
      );
      if ((step.planId || step.propose) && !data.publishToChannel) throw new ForbiddenException();
      await lockChannel(tx, run.channelId);
      const { selection, input } = await currentPreview(
        tx,
        person,
        run.channelId,
        data.previewId,
        run.entryId,
        verified,
      );
      if (input.profile.connection.key !== (consent ?? 'simulation')) throw new ForbiddenException();
      if (
        run.planVersion !== data.planVersion ||
        selection.revision !== run.revision ||
        fingerprint(selection) !== run.fingerprint ||
        step.position !== 1
      )
        conflict();
      const last = await latest(tx, stepId);
      let accepted;
      if (last && data.attempt === last.attempt) {
        if (last.publishToChannel !== data.publishToChannel) conflict();
        accepted = last;
      } else {
        if (data.attempt !== (last?.attempt ?? 0) + 1 || (last && isPending(last.state))) conflict();
        const correction =
          step.planId && step.planKey ? await checkAvailable(tx, step.planId, step.planKey) : !!last;
        await guardManualStart(tx, run, correction);
        accepted = one(
          await tx
            .insert(jobs)
            .values({
              projectId: run.projectId,
              channelId: run.channelId,
              runId,
              stepId,
              attempt: data.attempt,
              correction,
              sessionId: person.sessionId,
              previewId: data.previewId,
              publishToChannel: data.publishToChannel,
            })
            .returning(),
        );
        await reserve(tx, accepted, input, selection.quote);
        await audit(tx, accepted, 'start', 'confirmed', userId);
      }
      await tx.insert(jobRequests).values({ userId, key, fingerprint: requestHash, jobId: accepted.id });
      return accepted;
    });
    notifyRuns(job.channelId);
    return receiptFor(job);
  }

  @Post('runs/:runId/stop')
  @HttpCode(200)
  async stop(@Req() req: Request, @Param('runId') runId: string, @Body() body: unknown) {
    const { id: userId } = await requireUser(req);
    const { jobId } = stopRun.parse(body);
    const job = await db.transaction(async (tx) => {
      const run = one(
        await tx
          .select()
          .from(runs)
          .where(eq(runs.id, checkId(runId))),
      );
      const { role } = await channelAccess(userId, run.channelId, tx);
      ensureWriter(role);
      if (run.userId !== userId) ensureLead(role);
      const item = one(
        await tx
          .select()
          .from(jobs)
          .where(and(eq(jobs.runId, run.id), eq(jobs.id, jobId)))
          .for('update'),
      );
      if (item.state === 'queued' || item.state === 'claimed')
        return finish(tx, item, 'cancelled', 'stopped_before_dispatch', userId);
      if (item.state !== 'dispatching') return item;
      if (item.automationId)
        await tx
          .update(taskPlans)
          .set({ automationState: 'stopped' })
          .where(
            and(eq(taskPlans.automationId, item.automationId), eq(taskPlans.automationState, 'active')),
          );
      const stopping = one(
        await tx.update(jobs).set({ state: 'stopping' }).where(eq(jobs.id, jobId)).returning(),
      );
      await audit(tx, stopping, 'stop', 'abort_requested', userId);
      return stopping;
    });
    if (job.state === 'stopping') abortLocal(job.id);
    notifyRuns(job.channelId);
    return receiptFor(job);
  }

  @Patch('channels/:channelId/runs/:jobId/review')
  async rate(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('jobId') jobId: string,
    @Body() body: unknown,
  ) {
    const { id: userId } = await requireUser(req);
    const data = review.parse(body);
    await db.transaction(async (tx) => {
      const { role } = await channelAccess(userId, channelId, tx);
      ensureWriter(role);
      const item = one(
        await tx
          .select({
            sourceIds: runSteps.sourceIds,
            github: runSteps.github,
            mcpCallId: runSteps.mcpCallId,
          })
          .from(jobs)
          .innerJoin(messages, and(eq(messages.jobId, jobs.id), eq(messages.channelId, channelId)))
          .innerJoin(runs, eq(runs.id, jobs.runId))
          .innerJoin(runSteps, eq(runSteps.id, jobs.stepId))
          .where(
            and(
              eq(jobs.id, checkId(jobId)),
              eq(jobs.channelId, channelId),
              eq(jobs.state, 'succeeded'),
              eq(runSteps.propose, false),
              isNull(runSteps.planId),
              role === 'lead' ? undefined : eq(runs.userId, userId),
            ),
          ),
      );
      if (
        (item.sourceIds.length === 0 && !item.github && !item.mcpCallId) !==
        (data.evidence === 'none')
      )
        throw new BadRequestException();
      await tx
        .insert(answerReviews)
        .values({ jobId, userId, ...data })
        .onConflictDoUpdate({
          target: [answerReviews.jobId, answerReviews.userId],
          set: { ...data, updatedAt: new Date() },
        });
    });
    return { ok: true };
  }

  @Get('channels/:channelId/runs')
  async history(@Req() req: Request, @Param('channelId') channelId: string) {
    const { id: userId } = await requireUser(req);
    const { role } = await channelAccess(userId, channelId);
    ensureWriter(role);
    const records = await db
      .select({
        jobId: jobs.id,
        failure: sql<
          string | null
        >`case when ${jobs.state}='failed' then (select ${auditEvents.reason} from ${auditEvents} where ${auditEvents.jobId}=${jobs.id} and ${auditEvents.action}='finish' order by ${auditEvents.createdAt} desc limit 1) end`,
        messageId: messages.id,
        stepName,
        // A visible job ID groups identical inputs without exposing historical instructions.
        comparisonId: sql<
          string | null
        >`case when ${jobs.state}='succeeded' and ${messages.id} is not null
          and ${runSteps.planId} is null and not ${runSteps.propose} then
          first_value(${jobs.id}) over (partition by ${runs.entryId},${runs.revision},
          ${agentVersions.instructions} collate "C",${runSteps.sourceIds},${runSteps.github},${runSteps.mcpCallId},${runSteps.planId},
          ${runSteps.propose},${jobs.state},(${messages.id} is not null)
          order by ${jobs.createdAt},${jobs.id}) end`,
        durationMs: sql<
          number | null
        >`case when ${jobs.dispatchedAt} is not null and ${jobs.finishedAt} is not null then
          greatest(0,extract(epoch from (${jobs.finishedAt}-${jobs.dispatchedAt}))*1000)::float8 end`,
        review: { quality: answerReviews.quality, evidence: answerReviews.evidence },
        billing: {
          book: reservations.book,
          state: reservations.state,
          maximum: reservations.maximum,
          actual: reservations.actual,
        },
        withheld: sql<boolean>`${jobs.state} = 'blocked' and ${jobs.dispatchedAt} is not null`,
        runId: runs.id,
        stepId: runSteps.id,
        entryId: runs.entryId,
        revision: runs.revision,
        profileName: agentVersions.name,
        model: agentVersions.model,
        version: runSteps.version,
        startedBy: user.name,
        hasTool: sql<boolean>`${jobs.state}<>'blocked' and ${runSteps.mcpCallId} is not null`,
        githubCount: sql<number>`case when ${jobs.state}='blocked' then 0 else coalesce(jsonb_array_length(${runSteps.github}->'files'),0) end`,
        sourceIds: sql<
          string[]
        >`case when ${jobs.state} = 'blocked' then '{}'::uuid[] else ${runSteps.sourceIds} || ${runSteps.handoffIds} end`,
        attempt: jobs.attempt,
        state: jobs.state,
        createdAt: jobs.createdAt,
        finishedAt: jobs.finishedAt,
        result: jobs.result,
        inputCharacters:
          role === 'lead'
            ? jobs.inputCharacters
            : sql<number | null>`case when ${jobs.state} <> 'blocked' then ${jobs.inputCharacters} end`,
      })
      .from(jobs)
      .leftJoin(answerReviews, and(eq(answerReviews.jobId, jobs.id), eq(answerReviews.userId, userId)))
      .leftJoin(messages, eq(messages.jobId, jobs.id))
      .leftJoin(reservations, eq(reservations.jobId, jobs.id))
      .innerJoin(runs, eq(jobs.runId, runs.id))
      .innerJoin(user, eq(runs.userId, user.id))
      .innerJoin(runSteps, eq(jobs.stepId, runSteps.id))
      .innerJoin(
        agentVersions,
        and(
          eq(agentVersions.profileId, runSteps.profileId),
          eq(agentVersions.version, runSteps.version),
        ),
      )
      .where(and(eq(jobs.channelId, channelId), role === 'lead' ? undefined : eq(runs.userId, userId)))
      .orderBy(desc(jobs.createdAt), desc(jobs.id));
    return records.map((row) => ({ ...row, stepName: row.stepName ?? undefined }));
  }
}
