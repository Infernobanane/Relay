import { checkedCall } from '../mcp/access.ts';
import { type Verified, verifyBinding } from '../github/access.ts';
import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import {
  taskPlans,
  entries,
  revisions,
  messages,
  jobs,
  runSteps,
  runs,
  releases,
  user,
} from '../../../../libs/db/schema.ts';
import { stepTask, planBytes, type PlanDraft, type StepCost } from '../../../../libs/contracts/plans.ts';
import { cost } from '../../../../libs/contracts/billing.ts';
import type { AgentProfile } from '../../../../libs/contracts/agents.ts';
import type { Transaction } from '../database.ts';
import { checkId, one, conflict } from '../access/permissions.ts';
import { calculate, BillingError } from '../billing/ledger.ts';
import { finish } from './job-state.ts';

type Plan = typeof taskPlans.$inferSelect;

export const stepName = sql<string | null>`case when ${runSteps.planId} is not null then
 (select s->>'title' from ${taskPlans}, jsonb_array_elements(${taskPlans.draft}->'steps') s
  where ${taskPlans.id}=${runSteps.planId} and s->>'key'=${runSteps.planKey})
 when ${runSteps.propose} then 'Planung' end`;
export async function taskFor(tx: Transaction, channelId: string, entryId: string) {
  return one(
    await tx
      .select({
        revision: entries.revision,
        body: messages.body,
        entryId: entries.id,
        projectId: entries.projectId,
      })
      .from(entries)
      .innerJoin(
        revisions,
        and(eq(revisions.entryId, entries.id), eq(revisions.revision, entries.revision)),
      )
      .innerJoin(messages, eq(messages.id, revisions.messageId))
      .where(
        and(
          eq(entries.id, checkId(entryId)),
          eq(entries.channelId, channelId),
          eq(entries.kind, 'task'),
        ),
      ),
  );
}
export async function lastPlan(tx: Transaction, entryId: string) {
  const [record] = await tx
    .select()
    .from(taskPlans)
    .where(eq(taskPlans.entryId, entryId))
    .orderBy(desc(taskPlans.version))
    .limit(1);
  return record;
}
export async function costsFor(
  tx: Transaction,
  task: Awaited<ReturnType<typeof taskFor>>,
  draft: PlanDraft,
  agents: AgentProfile[],
) {
  const costs: StepCost[] = [];
  for (const step of draft.steps) {
    const profile = one(agents.filter((a) => a.id === step.profileId));
    if (profile.version !== step.version) conflict();
    const q = await calculate(
      tx,
      {
        entryId: task.entryId,
        revision: task.revision,
        profile,
        task: stepTask(task.body, draft.goal, step),
        sources: [],
        stepTitle: step.title,
      },
      task.projectId,
    );
    // Upper envelope for a single attempt including future handoffs. Actual
    // reservations use the lower, text-specific quote of each reviewed step.
    costs.push({
      key: step.key,
      book: q.book,
      priceId: q.priceId,
      grantId: q.grantId,
      maximum: cost(q, planBytes + (q.book === 'live' ? 512 : 0), q.maxOutput),
    });
  }
  return costs;
}
export function checkPrices(saved: StepCost[], fresh: StepCost[]) {
  for (const current of fresh) {
    const old = saved.find((item) => item.key === current.key);
    if (
      !old ||
      old.priceId !== current.priceId ||
      old.grantId !== current.grantId ||
      old.maximum !== current.maximum
    )
      throw new BillingError('PRICE_CHANGED');
  }
}

export async function readTexts(tx: Transaction, channelId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await tx
    .select({ id: messages.id, body: messages.body, revision: revisions.revision })
    .from(messages)
    .leftJoin(revisions, eq(revisions.messageId, messages.id))
    .leftJoin(entries, eq(entries.id, revisions.entryId))
    .where(
      and(
        eq(messages.channelId, channelId),
        eq(messages.origin, 'human'),
        inArray(messages.id, ids),
        ne(messages.body, ''),
        or(
          isNull(revisions.id),
          and(
            eq(entries.kind, 'knowledge'),
            isNotNull(entries.approvedBy),
            eq(entries.revision, revisions.revision),
          ),
        ),
      ),
    );
  return ids.map((id) => {
    const row = one(rows.filter((r) => r.id === id));
    return { ...row, kind: row.revision === null ? ('message' as const) : ('knowledge' as const) };
  });
}
export async function progressFor(tx: Transaction, planId: string) {
  const records = await tx
    .select({
      key: runSteps.planKey,
      jobId: jobs.id,
      state: jobs.state,
      messageId: messages.id,
      releasedBy: user.name,
      evidenceId: releases.evidenceId,
      knowledgeId: releases.knowledgeId,
    })
    .from(runSteps)
    .innerJoin(jobs, eq(jobs.stepId, runSteps.id))
    .leftJoin(messages, eq(messages.jobId, jobs.id))
    .leftJoin(releases, eq(releases.jobId, jobs.id))
    .leftJoin(user, eq(user.id, releases.approvedBy))
    .where(eq(runSteps.planId, planId))
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
  const seen = new Set<string>();
  return records.filter((row) => row.key && !seen.has(row.key) && seen.add(row.key));
}
export async function checkAvailable(tx: Transaction, planId: string, key: string) {
  const current = (await progressFor(tx, planId)).find((item) => item.key === key);
  if (current && !['failed', 'blocked', 'cancelled', 'uncertain'].includes(current.state)) conflict();
  return !!current;
}

// Every handoff points to a successful, publicly shared result of this exact
// plan. Recheck even indirect source revisions before forwarding derived text.
export async function handoffs(
  tx: Transaction,
  plan: Plan,
  key: string,
  verified: Verified,
  external = false,
) {
  const step = one(plan.draft.steps.filter((s) => s.key === key));
  if (!step.requires.length) return [];
  const rows = await tx
    .select({
      key: releases.key,
      id: messages.id,
      body: messages.body,
      sources: runSteps.sourceIds,
      github: runSteps.github,
      mcpCallId: runSteps.mcpCallId,
    })
    .from(releases)
    .innerJoin(jobs, and(eq(jobs.id, releases.jobId), eq(jobs.state, 'succeeded')))
    .innerJoin(
      runSteps,
      and(
        eq(runSteps.id, jobs.stepId),
        eq(runSteps.planId, plan.id),
        eq(runSteps.planKey, releases.key),
      ),
    )
    .innerJoin(
      messages,
      and(
        eq(messages.id, releases.messageId),
        eq(messages.jobId, jobs.id),
        eq(messages.channelId, plan.channelId),
      ),
    )
    .where(eq(releases.planId, plan.id));
  const sources = new Set<string>(),
    checked = new Set<string>();
  function visit(k: string) {
    if (checked.has(k)) return;
    checked.add(k);
    const record = rows.find((row) => row.key === k);
    if (!record) conflict();
    for (const id of record.sources) sources.add(id);
    one(plan.draft.steps.filter((s) => s.key === k)).requires.forEach(visit);
  }
  step.requires.forEach(visit);
  for (const row of rows) {
    if (!checked.has(row.key)) continue;
    if (row.github) await verifyBinding(tx, plan.channelId, row.github, verified, external);
    if (row.mcpCallId) await checkedCall(tx, plan.channelId, row.mcpCallId, external);
  }
  await readTexts(tx, plan.channelId, [...sources]);
  return step.requires.map((k) => {
    const { id, body } = one(rows.filter((row) => row.key === k));
    return { id, body, revision: plan.revision, kind: 'handoff' as const };
  });
}

export async function blockWaiting(tx: Transaction, entryId: string, revision: number, planId?: string) {
  await tx
    .update(taskPlans)
    .set({ automationState: 'changed' })
    .where(
      and(
        eq(taskPlans.entryId, entryId),
        eq(taskPlans.revision, revision),
        eq(taskPlans.automationState, 'active'),
      ),
    );
  // The writer holds the channel lock. A worker already holding a job lock
  // will independently revalidate the revision and plan after this commit.
  const waiting = await tx
    .select({ job: jobs })
    .from(jobs)
    .innerJoin(runs, eq(runs.id, jobs.runId))
    .innerJoin(runSteps, eq(runSteps.id, jobs.stepId))
    .where(
      and(
        eq(runs.entryId, entryId),
        eq(runs.revision, revision),
        planId ? eq(runSteps.planId, planId) : undefined,
        inArray(jobs.state, ['queued', 'claimed']),
      ),
    )
    .orderBy(jobs.id)
    .for('update', { of: jobs, skipLocked: true });
  for (const { job } of waiting) await finish(tx, job, 'blocked', 'stale_revision_or_profile');
}

export async function findKnowledge(tx: Transaction, channelId: string, term: string) {
  const vector = sql`to_tsvector('german', ${messages.body})`;
  const query = sql`plainto_tsquery('german',${term})`;
  return tx
    .select({ id: messages.id, body: messages.body, revision: entries.revision })
    .from(entries)
    .innerJoin(
      revisions,
      and(eq(revisions.entryId, entries.id), eq(revisions.revision, entries.revision)),
    )
    .innerJoin(messages, eq(messages.id, revisions.messageId))
    .where(
      and(
        eq(entries.channelId, channelId),
        eq(entries.kind, 'knowledge'),
        isNotNull(entries.approvedBy),
        eq(messages.origin, 'human'),
        term ? sql`${vector} @@ ${query}` : undefined,
      ),
    )
    .orderBy(desc(sql`ts_rank(${vector},${query})`), desc(messages.position))
    .limit(20);
}
