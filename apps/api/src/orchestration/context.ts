import { selectedTool } from '../mcp/access.ts';
import { NotFoundException } from '@nestjs/common';
import { type Verified, verifyBinding, pinKey } from '../github/access.ts';
import type { GithubPin } from '../../../../libs/contracts/github.ts';
import { handoffs, readTexts, lastPlan } from './planning.ts';
import { BillingError, calculate } from '../billing/ledger.ts';
import { stepTask, plannerInstruction } from '../../../../libs/contracts/plans.ts';
import { units } from '../../../../libs/contracts/billing.ts';
import { and, eq, gt } from 'drizzle-orm';
import { agentContext, type PreviewRequest } from '../../../../libs/contracts/agents.ts';
import { agentPreviews, entries, messages, revisions, taskPlans } from '../../../../libs/db/schema.ts';
import { checkId, conflict, one } from '../access/permissions.ts';
import type { Transaction } from '../database.ts';
import { profiles } from './profiles.ts';

export async function currentPreview(
  tx: Transaction,
  person: { id: string; sessionId: string },
  channelId: string,
  id: string,
  entryId?: string,
  verified?: Verified,
) {
  const selection = one(
    await tx
      .select()
      .from(agentPreviews)
      .where(
        and(
          eq(agentPreviews.id, checkId(id)),
          eq(agentPreviews.channelId, channelId),
          entryId ? eq(agentPreviews.entryId, checkId(entryId)) : undefined,
          eq(agentPreviews.userId, person.id),
          eq(agentPreviews.sessionId, person.sessionId),
          gt(agentPreviews.expiresAt, new Date()),
        ),
      ),
  );
  const input = await agentInput(
    tx,
    selection.projectId,
    channelId,
    selection.entryId,
    selection,
    'start',
    verified,
  );
  return { selection, input };
}

// Previews and queued jobs rebuild the context from authorized, current records.
// Message IDs identify immutable texts, including the exact knowledge revision.
export async function agentInput(
  tx: Transaction,
  projectId: string,
  channelId: string,
  entryId: string,
  selection: Omit<PreviewRequest, 'github' | 'mcpCallId'> & {
    github?: GithubPin | null;
    mcpCallId?: string | null;
    userId: string;
    sessionId: string;
  },
  phase: 'start' | 'publish' = 'start',
  verified?: Verified,
) {
  const profile = one((await profiles(tx, projectId)).filter((p) => p.id === selection.profileId));
  if (profile.version !== selection.version) conflict();
  const task = one(
    await tx
      .select({ revision: revisions.revision, body: messages.body })
      .from(entries)
      .innerJoin(
        revisions,
        and(
          eq(revisions.entryId, entries.id),
          // A late reply may refer only to the exact text authorized at dispatch.
          eq(revisions.revision, phase === 'publish' ? selection.revision : entries.revision),
        ),
      )
      .innerJoin(messages, eq(messages.id, revisions.messageId))
      .where(
        and(
          eq(entries.channelId, channelId),
          eq(entries.id, checkId(entryId)),
          eq(entries.kind, 'task'),
        ),
      ),
  );
  if (task.revision !== selection.revision) conflict();

  const external = profile.connection.key !== 'simulation';
  if (selection.github) {
    if (!verified?.pin || pinKey(verified.pin) !== pinKey(selection.github))
      throw new NotFoundException();
    await verifyBinding(tx, channelId, selection.github, verified, external);
  }
  const sources = [
    ...(await readTexts(tx, channelId, selection.sourceIds)),
    ...(selection.github ? verified!.sources : []),
    ...(await selectedTool(tx, channelId, entryId, selection, external)),
  ];
  const base = { profile, entryId, revision: task.revision, task: task.body, sources };
  if (selection.propose) {
    if (!profile.lead) conflict();
    return agentContext.parse({
      ...base,
      propose: true,
      task: task.body + '\n\nPlanungsauftrag · ' + plannerInstruction,
    });
  }
  if (!selection.planId || !selection.planKey) return agentContext.parse(base);
  const plan = one(
    await tx
      .select()
      .from(taskPlans)
      .where(
        and(
          eq(taskPlans.id, selection.planId),
          eq(taskPlans.entryId, entryId),
          eq(taskPlans.channelId, channelId),
          eq(taskPlans.revision, task.revision),
        ),
      ),
  );
  if (!plan.approvedBy) conflict();
  const step = one(plan.draft.steps.filter((s) => s.key === selection.planKey));
  if (step.profileId !== profile.id || step.version !== profile.version) conflict();
  const prior = await handoffs(tx, plan, step.key, verified, external);
  const context = agentContext.parse({
    ...base,
    stepTitle: step.title,
    testStep: step.test,
    task: stepTask(task.body, plan.draft.goal, step),
    sources: [...sources, ...prior],
  });
  if (phase === 'start') {
    if ((await lastPlan(tx, entryId))?.id !== plan.id) conflict();
    const approved = one(plan.costs.filter((p) => p.key === step.key));
    const q = await calculate(tx, context, projectId);
    if (
      approved.priceId !== q.priceId ||
      approved.grantId !== q.grantId ||
      units(q.maximumCost) > units(approved.maximum)
    )
      throw new BillingError('PRICE_CHANGED');
  }
  return context;
}
