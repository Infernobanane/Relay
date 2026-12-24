import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { ZodError } from 'zod';
import { and, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import {
  maxTaskCalls,
  maxCorrections,
  type PlannedStep,
  type AutomationChange,
  type AutomationState,
} from '../../../../libs/contracts/plans.ts';
import {
  agentPreviews,
  channels,
  entries,
  jobs,
  projects,
  reservations,
  runs,
  runSteps,
  session,
  taskPlans,
  user,
} from '../../../../libs/db/schema.ts';
import { db, type Transaction } from '../database.ts';
import { channelAccess, conflict, ensureLead, one } from '../access/permissions.ts';
import { BillingError, calculate, reserve } from '../billing/ledger.ts';
import { agentInput } from './context.ts';
import { audit, finish, type Job } from './job-state.ts';
import { progressFor } from './planning.ts';

type Plan = typeof taskPlans.$inferSelect;
type Task = { projectId: string; entryId: string; revision: number };
type Actor = { id: string; sessionId: string };

// Reservations and jobs are inserted atomically. Count even stopped attempts and
// earlier revisions. All admissions for the same task hold the channel lock.
async function usage(tx: Transaction, entryId: string) {
  return one(
    await tx
      .select({
        calls: sql<number>`count(*)::int`,
        corrections: sql<number>`count(*) filter (where ${jobs.correction} or ${jobs.attempt}>1)::int`,
        unresolved: sql<boolean>`coalesce(bool_or(${reservations.state}='unknown'),false)`,
      })
      .from(reservations)
      .innerJoin(jobs, eq(jobs.id, reservations.jobId))
      .where(eq(reservations.entryId, entryId)),
  );
}
async function enabled(tx: Transaction, projectId: string) {
  return one(
    await tx
      .select({ enabled: projects.automationEnabled })
      .from(projects)
      .where(eq(projects.id, projectId)),
  ).enabled;
}
export async function automationInfo(tx: Transaction, task: Task, plan: Plan | null) {
  return {
    enabled: await enabled(tx, task.projectId),
    state: plan?.automationState ?? 'off',
    id: plan?.automationId ?? null,
    ...(await usage(tx, task.entryId)),
  };
}
export async function guardManualStart(tx: Transaction, task: Task, correction: boolean) {
  // Disabling the project or saving a new version cannot reset a capped task.
  if (
    !(await enabled(tx, task.projectId)) &&
    !(
      await tx
        .select({ id: taskPlans.id })
        .from(taskPlans)
        .where(and(eq(taskPlans.entryId, task.entryId), isNotNull(taskPlans.automationId)))
        .limit(1)
    ).length
  )
    return;
  const count = await usage(tx, task.entryId);
  if (
    count.unresolved ||
    count.calls >= maxTaskCalls ||
    (correction && count.corrections >= maxCorrections)
  )
    conflict();
}

async function principal(tx: Transaction, plan: Plan, projectId: string) {
  const { automationUserId: id, automationSessionId: sessionId } = plan;
  if (!id || !sessionId || !plan.approvedBy || !(await enabled(tx, projectId))) conflict();
  ensureLead((await channelAccess(id, plan.channelId, tx)).role);
  one(
    await tx
      .select({ id: session.id })
      .from(session)
      .innerJoin(user, eq(user.id, session.userId))
      .where(
        and(
          eq(session.id, sessionId),
          eq(session.userId, id),
          eq(user.blocked, false),
          gt(session.expiresAt, sql`clock_timestamp()`),
        ),
      )
      .for('share'),
  );
  one(
    await tx
      .select({ id: entries.id })
      .from(entries)
      .where(
        and(eq(entries.id, plan.entryId), eq(entries.revision, plan.revision), eq(entries.done, false)),
      )
      .for('share'),
  );
  return { userId: id, sessionId };
}
export async function checkAutomation(tx: Transaction, job: Job, planId: string | null) {
  if (!job.automationId) return;
  if (!planId) conflict();
  const plan = one(
    await tx
      .select()
      .from(taskPlans)
      .where(
        and(
          eq(taskPlans.id, planId),
          eq(taskPlans.automationId, job.automationId),
          eq(taskPlans.automationState, 'active'),
        ),
      )
      .for('update'),
  );
  await principal(tx, plan, job.projectId);
  if ((await usage(tx, plan.entryId)).unresolved) conflict();
}

async function queue(
  tx: Transaction,
  plan: Plan,
  projectId: string,
  step: PlannedStep,
  actor: { userId: string; sessionId: string },
  correction: boolean,
) {
  const { entryId, channelId, revision } = plan;
  const { profileId, version } = step;
  if (!profileId || !plan.automationId) conflict();
  // No implicit tools, extra texts or provider consent. Handoffs are reconstructed
  // exclusively from the plan's explicitly released predecessors.
  const selection = {
    ...actor,
    profileId,
    version,
    sourceIds: [],
    revision,
    planId: plan.id,
    planKey: step.key,
  };
  const input = await agentInput(tx, projectId, channelId, entryId, selection);
  if (input.profile.connection.key !== 'simulation') conflict();
  const quote = await calculate(tx, input, projectId);
  const location = { projectId, channelId };
  const preview = one(
    await tx
      .insert(agentPreviews)
      .values({ ...location, ...selection, entryId, quote, expiresAt: new Date(Date.now() + 300000) })
      .returning({ id: agentPreviews.id }),
  );
  const run = one(
    await tx
      .insert(runs)
      .values({
        ...location,
        entryId,
        revision,
        userId: actor.userId,
        fingerprint: 'automation:' + randomUUID(),
      })
      .returning({ id: runs.id }),
  );
  const record = one(
    await tx
      .insert(runSteps)
      .values({
        ...location,
        runId: run.id,
        position: 1,
        profileId,
        version,
        sourceIds: [],
        planId: plan.id,
        planKey: step.key,
        handoffIds: input.sources.map((s) => s.id),
      })
      .returning({ id: runSteps.id }),
  );
  const job = one(
    await tx
      .insert(jobs)
      .values({
        ...location,
        runId: run.id,
        stepId: record.id,
        attempt: 1,
        sessionId: actor.sessionId,
        previewId: preview.id,
        publishToChannel: true,
        automationId: plan.automationId,
        correction,
      })
      .returning(),
  );
  await reserve(tx, job, input, quote);
  await audit(tx, job, 'start', correction ? 'automation_correction' : 'automation', actor.userId);
}

// Called only on an explicit start or a human release, never by model output.
// A savepoint preserves the release but rolls back the entire batch on failure.
export async function advance(tx: Transaction, projectId: string, planId: string, restart = false) {
  const [plan] = await tx
    .select()
    .from(taskPlans)
    .where(and(eq(taskPlans.id, planId), eq(taskPlans.automationState, 'active')))
    .for('update');
  if (!plan) return;
  const pause = async (automationState: AutomationState) => {
    await tx.update(taskPlans).set({ automationState }).where(eq(taskPlans.id, plan.id));
  };
  try {
    const actor = await principal(tx, plan, projectId);
    const count = await usage(tx, plan.entryId);
    if (count.unresolved) return pause('costs');
    const progress = await progressFor(tx, plan.id);
    const status = (key: string) => progress.find((p) => p.key === key);
    const steps = plan.draft.steps;
    if (steps.every((s) => status(s.key)?.releasedBy)) return pause('done');
    const ready = steps.filter((s) => {
      const prior = status(s.key);
      return (
        (!prior || (restart && ['failed', 'blocked', 'cancelled', 'uncertain'].includes(prior.state))) &&
        s.requires.every((k) => status(k)?.releasedBy)
      );
    });
    if (!ready.length) return;
    if (count.calls >= maxTaskCalls) {
      // Finish the already admitted work before closing a partially filled batch.
      if (progress.some((p) => ['queued', 'claimed', 'dispatching', 'stopping'].includes(p.state)))
        return;
      return pause('limit');
    }
    const local = ready.filter((s) =>
      plan.costs.some((c) => c.key === s.key && c.book === 'simulation'),
    );
    const batch = local.slice(0, maxTaskCalls - count.calls);
    if (count.corrections + batch.filter((s) => status(s.key)).length > maxCorrections)
      return pause('limit');
    await tx.transaction(async (nested) => {
      for (const step of batch) await queue(nested, plan, projectId, step, actor, !!status(step.key));
    });
  } catch (error) {
    if (error instanceof BillingError) return pause('budget');
    if (error instanceof HttpException || error instanceof ZodError) return pause('access');
    throw error;
  }
}

async function cancelWaiting(tx: Transaction, ids: string[]) {
  if (!ids.length) return;
  const waiting = await tx
    .select()
    .from(jobs)
    .where(and(inArray(jobs.automationId, ids), inArray(jobs.state, ['queued', 'claimed'])))
    .orderBy(jobs.id)
    .for('update', { skipLocked: true });
  for (const job of waiting) await finish(tx, job, 'cancelled', 'automation_stopped');
}

// Startup is a hard boundary even when restoring the application and DB together.
export async function pauseAfterRestart() {
  await db.transaction(async (tx) => {
    const stopped = await tx
      .update(taskPlans)
      .set({ automationState: 'restart' })
      .where(eq(taskPlans.automationState, 'active'))
      .returning({ id: taskPlans.automationId });
    await cancelWaiting(
      tx,
      stopped.flatMap((p) => (p.id ? [p.id] : [])),
    );
  });
}
export async function changeAutomation(
  tx: Transaction,
  task: Task,
  plan: Plan | undefined,
  person: Actor,
  data: AutomationChange,
) {
  const { projectId } = task;
  if (data.action === 'enable' || data.action === 'disable') {
    await tx
      .update(projects)
      .set({ automationEnabled: data.action === 'enable' })
      .where(eq(projects.id, projectId));
    if (data.action === 'disable') {
      const stopped = await tx
        .update(taskPlans)
        .set({ automationState: 'stopped' })
        .where(
          and(
            inArray(
              taskPlans.channelId,
              tx.select({ id: channels.id }).from(channels).where(eq(channels.projectId, projectId)),
            ),
            eq(taskPlans.automationState, 'active'),
          ),
        )
        .returning({ id: taskPlans.automationId });
      await cancelWaiting(
        tx,
        stopped.flatMap((p) => (p.id ? [p.id] : [])),
      );
    }
    return;
  }
  if (
    !('planId' in data) ||
    !plan?.approvedBy ||
    plan.id !== data.planId ||
    plan.revision !== task.revision ||
    plan.automationId !== data.expected
  )
    conflict();
  if (data.action === 'stop') {
    if (plan.automationState !== 'active') conflict();
    await tx.update(taskPlans).set({ automationState: 'stopped' }).where(eq(taskPlans.id, plan.id));
    if (plan.automationId) await cancelWaiting(tx, [plan.automationId]);
    return;
  }
  if (
    !(await enabled(tx, projectId)) ||
    plan.automationState === 'active' ||
    plan.automationState === 'done' ||
    (await progressFor(tx, plan.id)).some((p) =>
      ['queued', 'claimed', 'dispatching', 'stopping'].includes(p.state),
    )
  )
    conflict();
  await tx
    .update(taskPlans)
    .set({
      automationState: 'active',
      automationId: randomUUID(),
      automationUserId: person.id,
      automationSessionId: person.sessionId,
    })
    .where(eq(taskPlans.id, plan.id));
  await advance(tx, projectId, plan.id, true);
}
