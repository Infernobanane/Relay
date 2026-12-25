import { checkAutomation } from './automation.ts';
import { clientInput } from '../mcp/server/access.ts';
import { jobFiles, refresh, type Verified } from '../github/access.ts';
import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { and, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';
import { generateOpenAI } from '../providers/openai.ts';
import { generateAnthropic } from '../providers/anthropic.ts';
import { generateGemini } from '../providers/gemini.ts';
import type { Generation } from '../providers/generation.ts';
import { generateMcp } from '../providers/mcp.ts';
import { endpoint } from '../mcp/network.ts';
import { grant, credential, gateway } from '../providers/connection.ts';
import { type AgentContext } from '../../../../libs/contracts/agents.ts';
import { jobs, reservations, runs, runSteps, session, user } from '../../../../libs/db/schema.ts';
import { channelAccess, ensureWriter, one } from '../access/permissions.ts';
import { notify, notifyRuns } from '../chat/live.ts';
import { appendMessage, lockChannel } from '../chat/append-message.ts';
import { db, type Transaction } from '../database.ts';
import { parseSuggestion, describePlan } from '../providers/planner.ts';
import { simulate } from '../providers/simulation.ts';
import { agentInput } from './context.ts';
import { audit, finish, type Job } from './job-state.ts';
import { checkDispatch, inputBytes, BillingError } from '../billing/ledger.ts';

const running = new Map<string, AbortController>();
export function abortLocal(jobId: string) {
  running.get(jobId)?.abort();
}

const leaseDeadline = sql`clock_timestamp() + interval '30 seconds'`;

// Once dispatch is possible, an expired lease must never trigger another send.
async function claim() {
  return db.transaction(async (tx) => {
    // Serialize only the short claim, even when two workers wake together.
    await tx.execute(sql`select pg_advisory_xact_lock(431602)`);
    const slots = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          inArray(jobs.state, ['claimed', 'dispatching', 'stopping']),
          gt(jobs.leaseUntil, sql`clock_timestamp()`),
        ),
      )
      .limit(2);
    if (slots.length >= 2) return;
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

async function authorizedInput(
  tx: Transaction,
  job: Job,
  phase: 'start' | 'publish',
  verified: Verified,
) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${job.projectId}))`);
  if (job.clientRequestId) {
    const input = await clientInput(tx, job.clientRequestId, job.channelId);
    if (phase === 'publish') await checkProvider(tx, job, input);
    return { input, channel: null };
  }
  if (!job.runId || !job.stepId || !job.sessionId) throw new HttpException('Invalid job', 403);
  const { run, step } = one(
    await tx
      .select({ run: runs, step: runSteps })
      .from(runs)
      .innerJoin(runSteps, eq(runSteps.runId, runs.id))
      .where(and(eq(runs.id, job.runId), eq(runSteps.id, job.stepId))),
  );
  // Serialize against project membership and profile changes. A deleted session
  // is a revocation, not a reason to run as the project owner.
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
  // All sources must still be readable by the entire destination channel.
  const channel = await lockChannel(tx, job.channelId);
  const access = await channelAccess(run.userId, job.channelId, tx);
  ensureWriter(access.role);
  await checkAutomation(tx, job, step.planId);
  const input = await agentInput(
    tx,
    job.projectId,
    job.channelId,
    run.entryId,
    {
      revision: run.revision,
      profileId: step.profileId,
      version: step.version,
      sourceIds: step.sourceIds,
      github: step.github,
      mcpCallId: step.mcpCallId,
      userId: run.userId,
      sessionId: job.sessionId,
      planId: step.planId,
      planKey: step.planKey,
      propose: step.propose,
    },
    phase,
    verified,
  );
  if (phase === 'publish') await checkProvider(tx, job, input);
  return { input, channel };
}
async function checkProvider(tx: Transaction, job: Job, input: AgentContext) {
  if (input.profile.connection.key !== 'simulation') {
    const record = one(
      await tx
        .select({ id: reservations.grantId })
        .from(reservations)
        .where(eq(reservations.jobId, job.id)),
    );
    if (!record.id || record.id !== (await grant(tx, job.projectId, input.profile.connection.key)))
      throw new HttpException('Revoked', 403);
  }
}

async function markDispatch(jobId: string, leaseId: string, verified: Verified) {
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
    let quote;
    try {
      input = (await authorizedInput(tx, job, 'start', verified)).input;
      quote = await checkDispatch(tx, job, input);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      await finish(
        tx,
        job,
        'blocked',
        error instanceof BillingError
          ? error.code
          : error.getStatus() === 409
            ? 'stale_revision_or_profile'
            : 'access_or_source_revoked',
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
    await audit(tx, dispatched, 'dispatch', quote.book === 'live' ? quote.provider : 'local_simulation');
    const key = input.profile.connection.key;
    return {
      input,
      quote,
      binding: key === 'mcp' ? await gateway(tx) : undefined,
      apiKey: key !== 'simulation' && key !== 'mcp' ? await credential(tx, key) : '',
    };
  });
}

async function complete(
  jobId: string,
  leaseId: string,
  { output, outcome, reason, unresolvedId }: Generation,
  verified: Verified,
) {
  if (output) verified = await refresh(verified).catch(() => undefined);
  const published = await db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.leaseId, leaseId)))
      .for('update');
    if (!job) return;
    if (outcome === 'unknown' && unresolvedId)
      await tx
        .update(reservations)
        .set({ providerId: unresolvedId })
        .where(eq(reservations.jobId, jobId));
    if (job.state === 'stopping') {
      await finish(
        tx,
        job,
        outcome === 'unknown' ? 'uncertain' : 'cancelled',
        'stop_requested',
        undefined,
        undefined,
        outcome,
      );
      return;
    }
    if (job.state !== 'dispatching') return;
    if (!output) {
      await finish(
        tx,
        job,
        outcome === 'unknown' ? 'uncertain' : 'failed',
        reason,
        undefined,
        undefined,
        outcome,
      );
      return;
    }

    const inputCharacters = output.usage?.inputCharacters ?? null;
    let authorized;
    try {
      authorized = await authorizedInput(tx, job, 'publish', verified);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      // Discard the text even from the private history after a revocation.
      await finish(tx, job, 'blocked', 'publication_revoked', undefined, { inputCharacters }, outcome);
      return;
    }
    const suggested = authorized.input.propose ? parseSuggestion(output.text) : undefined;
    if (authorized.input.propose && !suggested) {
      await finish(tx, job, 'failed', 'invalid_plan', undefined, { inputCharacters }, outcome);
      return;
    }
    const text = suggested ? describePlan(suggested) : output.text;
    const saved = await finish(
      tx,
      job,
      'succeeded',
      reason,
      undefined,
      {
        result: text,
        suggestion: suggested,
        inputCharacters,
      },
      outcome,
    );
    if (!job.publishToChannel || !authorized.channel) return;
    // Saving the result and publishing it are one commit. No composer commands
    // or user-supplied author fields are processed for provider output.
    await appendMessage(tx, authorized.channel, { origin: 'agent', jobId }, text);
    await audit(tx, saved, 'publish', 'channel_message');
    return job.channelId;
  });
  if (published) notify(published);
}

// Counting and generation are separate requests. Recheck the lease, consent,
// project access, current text and cost cap between the two requests.
async function authorizeGeneration(jobId: string, leaseId: string, verified: Verified) {
  await refresh(verified);
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.id, jobId),
          eq(jobs.leaseId, leaseId),
          eq(jobs.state, 'dispatching'),
          gt(jobs.leaseUntil, sql`clock_timestamp()`),
        ),
      )
      .for('update');
    if (!job) return false;
    const { input } = await authorizedInput(tx, job, 'start', verified);
    await checkDispatch(tx, job, input);
    return true;
  });
}
async function generateLocal(input: AgentContext, signal: AbortSignal): Promise<Generation> {
  const output = await simulate(input, 'queued', signal).catch(() => undefined);
  return {
    output,
    reason: output ? 'simulation_completed' : 'simulation_failed',
    outcome: !output
      ? 'release'
      : output.usage
        ? { input: Math.max(6000, inputBytes(input)), output: 1000 }
        : 'unknown',
  };
}

async function work() {
  const job = await claim();
  if (!job) return false;
  const controller = new AbortController();
  try {
    if (!job.leaseId) return true;
    running.set(job.id, controller);
    const leaseId = job.leaseId;
    const verified = await jobFiles(job).catch(() => undefined);
    const dispatch = await markDispatch(job.id, leaseId, verified);
    if (!dispatch) return true;
    const { input, quote } = dispatch;
    if (!job.clientRequestId) notifyRuns(job.channelId);
    // Never hold a PostgreSQL transaction across a provider call.
    const key = input.profile.connection.key;
    const generate = { openai: generateOpenAI, anthropic: generateAnthropic, gemini: generateGemini };
    const authorize = () => authorizeGeneration(job.id, leaseId, verified);
    const binding = dispatch.binding;
    let generation: Generation;
    if (key === 'simulation') generation = await generateLocal(input, controller.signal);
    else if (key === 'mcp')
      generation = binding
        ? await generateMcp(
            endpoint(binding.url, binding.token, true),
            binding,
            input,
            controller.signal,
            authorize,
          )
        : { reason: 'mcp_unavailable', outcome: 'release' };
    else generation = await generate[key](dispatch.apiKey, input, quote, controller.signal, authorize);
    await complete(job.id, leaseId, generation, verified);
    return true;
  } finally {
    if (running.get(job.id) === controller) running.delete(job.id);
    if (!job.clientRequestId) notifyRuns(job.channelId);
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
