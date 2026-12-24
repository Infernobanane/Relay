import { and, eq, inArray } from 'drizzle-orm';
import type { JobState } from '../../../../libs/contracts/runs.ts';
import { auditEvents, jobs, clientRequests, taskPlans, runs } from '../../../../libs/db/schema.ts';
import type { Transaction } from '../database.ts';
import { one } from '../access/permissions.ts';
import { settle, type Outcome } from '../billing/ledger.ts';

export type Job = typeof jobs.$inferSelect;
export function receiptFor(job: Job) {
  return { jobId: job.id, state: job.state, attempt: job.attempt };
}
export function audit(tx: Transaction, job: Job, action: string, reason: string, actorId?: string) {
  return tx.insert(auditEvents).values({ jobId: job.id, decision: job.state, action, reason, actorId });
}

// Caller holds the job row lock. Terminal states release the worker lease.
export async function finish(
  tx: Transaction,
  job: Job,
  state: Exclude<JobState, 'queued' | 'claimed' | 'dispatching' | 'stopping'>,
  reason: string,
  actorId?: string,
  output?: { result?: string; suggestion?: Job['suggestion']; inputCharacters: number | null },
  outcome: Outcome = job.dispatchedAt ? 'unknown' : 'release',
) {
  if (job.runId && outcome === 'unknown') {
    // An unresolved manually confirmed provider call also freezes the task.
    await tx
      .update(taskPlans)
      .set({ automationState: 'costs' })
      .where(
        and(
          eq(taskPlans.automationState, 'active'),
          inArray(
            taskPlans.entryId,
            tx.select({ entryId: runs.entryId }).from(runs).where(eq(runs.id, job.runId)),
          ),
        ),
      );
  } else if (job.automationId && state !== 'succeeded') {
    await tx
      .update(taskPlans)
      .set({
        automationState: state === 'cancelled' ? 'stopped' : state === 'blocked' ? 'access' : 'failed',
      })
      .where(and(eq(taskPlans.automationId, job.automationId), eq(taskPlans.automationState, 'active')));
  }
  await settle(tx, job.id, outcome);
  if (job.clientRequestId)
    await tx
      .update(clientRequests)
      .set({ prompt: null })
      .where(eq(clientRequests.id, job.clientRequestId));
  const saved = one(
    await tx
      .update(jobs)
      .set({ state, leaseUntil: null, leaseId: null, finishedAt: new Date(), ...output })
      .where(eq(jobs.id, job.id))
      .returning(),
  );
  await audit(tx, saved, 'finish', reason, actorId);
  return saved;
}
