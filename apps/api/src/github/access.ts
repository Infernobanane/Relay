import { ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { and, eq, gt, isNotNull } from 'drizzle-orm';
import { ZodError } from 'zod';
import type { FileSelection, GithubPin } from '../../../../libs/contracts/github.ts';
import {
  agentPreviews,
  jobs,
  releases,
  repositoryBindings,
  runs,
  runSteps,
  session,
  taskPlans,
  user,
} from '../../../../libs/db/schema.ts';
import { channelAccess, checkId, ensureWriter, one } from '../access/permissions.ts';
import { env } from '../config.ts';
import { db, type Transaction } from '../database.ts';
import { connect, Rejected } from './client.ts';

export const options = {
  appId: env.RELAY_GITHUB_APP_ID,
  privateKey: env.RELAY_GITHUB_PRIVATE_KEY_BASE64,
};
type Binding = typeof repositoryBindings.$inferSelect;
type Selection = {
  github?: FileSelection | GithubPin | null;
  planId?: string | null;
  planKey?: string | null;
};
export async function guarded<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Rejected || error instanceof ZodError) throw new NotFoundException();
    throw new ServiceUnavailableException();
  }
}
export function repo(row: Binding, timeout = 8000) {
  return guarded(() =>
    connect(
      options,
      {
        installationId: Number(row.installationId),
        repositoryId: Number(row.repositoryId),
        repository: row.repository,
      },
      globalThis.fetch,
      timeout,
    ),
  );
}
export async function access(
  store: Transaction | typeof db,
  channelId: string,
  selection: FileSelection,
  external = false,
) {
  const row = one(
    await store
      .select()
      .from(repositoryBindings)
      .where(
        and(
          eq(repositoryBindings.id, selection.bindingId),
          eq(repositoryBindings.channelId, channelId),
          eq(repositoryBindings.version, selection.version),
        ),
      ),
  );
  if (selection.files.some((file) => !row.paths.includes(file.path))) throw new NotFoundException();
  if (external && !row.external) throw new ForbiddenException();
  return row;
}
export async function rememberCheck(store: typeof db | Transaction, channelId: string, pin: GithubPin) {
  const { checkedAt } = one(
    await store
      .update(repositoryBindings)
      .set({ checkedAt: new Date(), updatedAt: repositoryBindings.updatedAt })
      .where(
        and(
          eq(repositoryBindings.id, pin.bindingId),
          eq(repositoryBindings.channelId, channelId),
          eq(repositoryBindings.version, pin.version),
        ),
      )
      .returning({ checkedAt: repositoryBindings.checkedAt }),
  );
  return checkedAt.toISOString();
}
export function pinKey(pin: GithubPin) {
  return JSON.stringify([
    pin.bindingId,
    pin.version,
    pin.commit,
    pin.files.map((f) => [f.path, f.from, f.to, f.blob]),
  ]);
}

// Collect only the prerequisites of this step. The transaction verifies the same
// bindings again locally, after the network round trip, before using any text.
async function inherited(channelId: string, planId: string, key: string, includeSelf?: string) {
  const plan = one(
    await db
      .select()
      .from(taskPlans)
      .where(and(eq(taskPlans.id, planId), eq(taskPlans.channelId, channelId))),
  );
  const required = new Set<string>();
  function visit(k: string) {
    if (required.has(k)) return;
    required.add(k);
    one(plan.draft.steps.filter((s) => s.key === k)).requires.forEach(visit);
  }
  visit(key);
  if (!includeSelf) required.delete(key);
  if (!required.size) return [];
  const records = await db
    .select({ key: runSteps.planKey, pin: runSteps.github, jobId: jobs.id, released: releases.jobId })
    .from(runSteps)
    .innerJoin(jobs, eq(jobs.stepId, runSteps.id))
    .leftJoin(releases, eq(releases.jobId, jobs.id))
    .where(
      and(
        eq(runSteps.planId, planId),
        eq(runSteps.channelId, channelId),
        eq(jobs.state, 'succeeded'),
        isNotNull(runSteps.github),
      ),
    );
  return records.flatMap((r) =>
    r.key &&
    required.has(r.key) &&
    r.pin &&
    (r.key === key && includeSelf !== 'released' ? r.jobId === includeSelf : !!r.released)
      ? [r.pin]
      : [],
  );
}

export async function loadFiles(
  userId: string,
  channelId: string,
  selection: Selection,
  includeSelf?: string,
) {
  const direct = selection.github;
  if (!direct && !selection.planId) return;
  ensureWriter((await channelAccess(userId, channelId)).role);
  const prior =
    selection.planId && selection.planKey
      ? await inherited(channelId, selection.planId, selection.planKey, includeSelf)
      : [];
  if (!direct && !prior.length) return;
  const bindings = new Map<string, Binding>();
  for (const item of direct ? [direct, ...prior] : prior) {
    const row = await access(db, channelId, item);
    bindings.set(row.id, row);
  }
  const clients = new Map(
    await Promise.all([...bindings.values()].map(async (row) => [row.id, await repo(row)] as const)),
  );
  const client = direct ? clients.get(direct.bindingId) : undefined;
  const pin =
    direct && client
      ? 'commit' in direct
        ? direct
        : await guarded(() => client.resolve(bindings.get(direct.bindingId)!.branch, direct))
      : undefined;
  const sources = pin && client ? await guarded(() => client.read(pin)) : [];
  return { pin, sources, bindings };
}
export type Verified = Awaited<ReturnType<typeof loadFiles>>;
export async function refresh(verified: Verified) {
  if (verified) await Promise.all([...verified.bindings.values()].map((row) => repo(row, 3500)));
  return verified;
}
export async function verifyBinding(
  tx: Transaction,
  channelId: string,
  pin: GithubPin,
  verified: Verified,
  external = false,
) {
  if (verified?.bindings.get(pin.bindingId)?.version !== pin.version) throw new NotFoundException();
  await access(tx, channelId, pin, external);
}
export async function previewFiles(
  person: { id: string; sessionId: string },
  id: string,
  channelId?: string,
) {
  const [record] = await db
    .select()
    .from(agentPreviews)
    .where(
      and(
        eq(agentPreviews.id, checkId(id)),
        eq(agentPreviews.userId, person.id),
        eq(agentPreviews.sessionId, person.sessionId),
        channelId ? eq(agentPreviews.channelId, checkId(channelId)) : undefined,
        gt(agentPreviews.expiresAt, new Date()),
      ),
    );
  return record ? loadFiles(person.id, record.channelId, record) : undefined;
}
export async function jobFiles(job: typeof jobs.$inferSelect) {
  if (!job.sessionId || !job.stepId) return;
  const [record] = await db
    .select({ step: runSteps, userId: runs.userId })
    .from(runSteps)
    .innerJoin(runs, eq(runSteps.runId, runs.id))
    .innerJoin(user, eq(user.id, runs.userId))
    .innerJoin(session, eq(session.userId, runs.userId))
    .where(
      and(
        eq(runSteps.id, job.stepId),
        eq(session.id, job.sessionId),
        gt(session.expiresAt, new Date()),
        eq(user.blocked, false),
      ),
    );
  return record ? loadFiles(record.userId, job.channelId, record.step) : undefined;
}
