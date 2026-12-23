import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { and, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';
import { type AgentContext, testConnection } from '../../../../libs/contracts/agents.ts';
import { channels, jobs, runs, runSteps, session, user } from '../../../../libs/db/schema.ts';
import { channelAccess, ensureWriter, one } from '../access/permissions.ts';
import { notifyRuns } from '../chat/live.ts';
import { db, type Transaction } from '../database.ts';
import { simulate } from '../providers/simulation.ts';
import { agentInput } from './context.ts';
import { audit, finish, type Job } from './job-state.ts';

const running = new Map<string, AbortController>();
export function abortLocal(jobId: string) {
  running.get(jobId)?.abort();
}

const leaseDeadline = sql`clock_timestamp() + interval '30 seconds'`;

// Once dispatch is possible, an expired lease must never trigger another send.
async function claim() {
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select()
      .from(jobs)
      .where(
        or(
          eq(jobs.state, 'queued'),
          and(
            inArray(jobs.state, ['claimed', 'dispatching', 'stopping']),
            lte(jobs.leaseUntil, sql`now()`),
          ),
        ),
      )
      .orderBy(jobs.createdAt, jobs.id)
      .limit(1)
      .for('update', { skipLocked: true });
    if (!item) return;
    if (item.state === 'dispatching' || item.state === 'stopping') {
      return finish(tx, item, 'uncertain', 'dispatch_lease_expired');
    }
    const job = one(
      await tx
        .update(jobs)
        .set({
          state: 'claimed',
          leaseId: randomUUID(),
          leaseUntil: leaseDeadline,
        })
        .where(eq(jobs.id, item.id))
        .returning(),
    );
    await audit(tx, job, 'claim', item.state === 'claimed' ? 'recovered' : 'queued');
    return job;
  });
}

async function authorizedInput(tx: Transaction, job: Job): Promise<AgentContext> {
  const { run, step } = one(
    await tx
      .select({ run: runs, step: runSteps })
      .from(runs)
      .innerJoin(runSteps, eq(runSteps.runId, runs.id))
      .where(and(eq(runs.id, job.runId), eq(runSteps.id, job.stepId))),
  );
  // Serialize against project membership and profile changes. A deleted session
  // is a revocation, not a reason to run as the project owner.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${job.projectId}))`);
  one(
    await tx
      .select({ id: session.id })
      .from(session)
      .innerJoin(user, eq(user.id, session.userId))
      .where(
        and(
          eq(session.id, job.sessionId),
          eq(session.userId, run.userId),
          gt(session.expiresAt, sql`clock_timestamp()`),
          eq(user.blocked, false),
        ),
      )
      .for('share'),
  );
  // Chat writes take the corresponding update lock before advancing a task
  // or knowledge revision. Keep both reads current until the dispatch commit.
  one(
    await tx
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.id, job.channelId))
      .for('share'),
  );
  const access = await channelAccess(run.userId, job.channelId, tx);
  ensureWriter(access.role);
  const input = await agentInput(tx, job.projectId, job.channelId, run.entryId, {
    revision: run.revision,
    profileId: step.profileId,
    version: step.version,
    sourceIds: step.sourceIds,
  });
  // Only the zero-cost simulator may run until R04 provides a real budget gate.
  if (
    input.profile.connection.key !== testConnection.key ||
    input.profile.connection.model !== testConnection.model
  )
    throw new HttpException('Unsupported connection', 403);
  return input;
}

async function markDispatch(jobId: string, leaseId: string) {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.id, jobId),
          eq(jobs.state, 'claimed'),
          eq(jobs.leaseId, leaseId),
          gt(jobs.leaseUntil, sql`clock_timestamp()`),
        ),
      )
      .for('update');
    if (!job) return;
    let input: AgentContext;
    try {
      input = await authorizedInput(tx, job);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      await finish(
        tx,
        job,
        'blocked',
        error.getStatus() === 409 ? 'stale_revision_or_profile' : 'access_or_source_revoked',
      );
      return;
    }
    const dispatched = one(
      await tx
        .update(jobs)
        .set({
          state: 'dispatching',
          dispatchedAt: new Date(),
          leaseUntil: leaseDeadline,
        })
        .where(eq(jobs.id, job.id))
        .returning(),
    );
    await audit(tx, dispatched, 'dispatch', 'local_simulation');
    return input;
  });
}

async function complete(
  jobId: string,
  leaseId: string,
  output: Awaited<ReturnType<typeof simulate>> | undefined,
) {
  await db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.leaseId, leaseId)))
      .for('update');
    if (!job) return;
    if (job.state === 'stopping') {
      await finish(tx, job, 'cancelled', 'local_simulation_stopped');
    } else if (job.state === 'dispatching') {
      if (!output) await finish(tx, job, 'failed', 'simulation_failed');
      else
        await finish(tx, job, 'succeeded', 'simulation_completed', undefined, {
          result: output.text,
          inputCharacters: output.usage?.inputCharacters ?? null,
        });
    }
  });
}

async function work() {
  const job = await claim();
  if (!job) return false;
  const controller = new AbortController();
  try {
    if (!job.leaseId) return true;
    running.set(job.id, controller);
    const input = await markDispatch(job.id, job.leaseId);
    if (!input) return true;
    notifyRuns(job.channelId);
    // Never hold a PostgreSQL transaction across a provider call.
    const output = await simulate(input, 'queued', controller.signal).catch(() => undefined);
    await complete(job.id, job.leaseId, output);
    return true;
  } finally {
    if (running.get(job.id) === controller) running.delete(job.id);
    notifyRuns(job.channelId);
  }
}

export function startWorkers(count: number) {
  const tick = async () => {
    let delay = 750;
    try {
      if (await work()) delay = 0;
    } catch {
      console.warn('Warteschlange vorübergehend nicht verfügbar.');
      delay = 3000;
    }
    setTimeout(() => void tick(), delay).unref();
  };
  for (let i = 0; i < count; i++) void tick();
}
