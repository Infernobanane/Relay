import {
  Body,
  ForbiddenException,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { id } from '../../../../libs/contracts/relay.ts';
import { isPending, prepareRun, startStep, stopRun } from '../../../../libs/contracts/runs.ts';
import {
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
import { reserve } from '../billing/ledger.ts';

function fingerprint(selection: {
  profileId: string;
  version: number;
  sourceIds: string[];
  planId: string | null;
  planKey: string | null;
  propose: boolean;
}) {
  return digest(
    JSON.stringify([
      selection.profileId,
      selection.version,
      selection.sourceIds,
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
    return db.transaction(async (tx) => {
      const { projectId, role } = await channelAccess(person.id, channelId, tx);
      ensureWriter(role);
      const { selection, input } = await currentPreview(tx, person, channelId, previewId);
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
    const requestHash = digest(
      JSON.stringify([
        checkId(runId),
        checkId(stepId),
        data.previewId,
        data.planVersion,
        data.attempt,
        // Keep the original fingerprint for requests from pre-R03 clients.
        ...(data.publishToChannel ? ['publish'] : []),
        ...(data.confirmOpenAI ? ['openai'] : []),
      ]),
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

      const step = one(
        await tx
          .select()
          .from(runSteps)
          .where(and(eq(runSteps.runId, run.id), eq(runSteps.id, stepId))),
      );
      if (step.planId || step.propose) {
        if (!data.publishToChannel) throw new ForbiddenException();
        await lockChannel(tx, run.channelId);
      }
      const { selection, input } = await currentPreview(
        tx,
        person,
        run.channelId,
        data.previewId,
        run.entryId,
      );
      if ((input.profile.connection.key === 'openai') !== !!data.confirmOpenAI)
        throw new ForbiddenException();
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
        if (step.planId && step.planKey) await checkAvailable(tx, step.planId, step.planKey);
        accepted = one(
          await tx
            .insert(jobs)
            .values({
              projectId: run.projectId,
              channelId: run.channelId,
              runId,
              stepId,
              attempt: data.attempt,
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
