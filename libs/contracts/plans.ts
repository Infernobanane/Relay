import * as z from 'zod/v4';
import { id, revision } from './relay.ts';
import { amount, book } from './billing.ts';

export const maxTaskCalls = 6;
export const maxCorrections = 1;
export const automationState = z.enum([
  'off',
  'active',
  'stopped',
  'restart',
  'limit',
  'costs',
  'access',
  'budget',
  'failed',
  'done',
  'changed',
]);
export type AutomationState = z.infer<typeof automationState>;
export const automationChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['enable', 'disable']), confirm: z.literal(true) }),
  z.strictObject({
    action: z.enum(['start', 'stop']),
    planId: id,
    expected: id.nullable(),
    confirm: z.literal(true),
  }),
]);
export type AutomationChange = z.infer<typeof automationChange>;
export const stepLimit = 8;
export const planBytes = 48000;
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !v.includes('\0'));
export const stepKey = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);
const base = z.strictObject({
  key: stepKey,
  title: text(80),
  result: text(320),
  criteria: text(320),
  test: z.boolean(),
  requires: z.array(stepKey).max(stepLimit - 1),
});
export const proposedStep = base.extend({ role: z.enum(['lead', 'specialist', 'review']) });
export const plannedStep = base.extend({
  profileId: id.nullable(),
  version: revision,
  manual: z.boolean(),
});
export type PlannedStep = z.infer<typeof plannedStep>;

export function validGraph({ steps }: { steps: { key: string; requires: string[] }[] }) {
  const graph = new Map(steps.map((s) => [s.key, s.requires]));
  if (graph.size !== steps.length) return false;
  const path = new Set<string>(),
    done = new Set<string>();
  function visit(key: string): boolean {
    if (done.has(key)) return true;
    const dependencies = graph.get(key);
    if (!dependencies || path.has(key) || new Set(dependencies).size !== dependencies.length)
      return false;
    path.add(key);
    if (!dependencies.every(visit)) return false;
    path.delete(key);
    done.add(key);
    return true;
  }
  return steps.every((s) => visit(s.key));
}
export const suggestion = z
  .strictObject({ goal: text(400), steps: z.array(proposedStep).min(1).max(stepLimit) })
  .refine(validGraph);
export type Suggestion = z.infer<typeof suggestion>;
export const planDraft = z
  .strictObject({ goal: text(400), steps: z.array(plannedStep).min(1).max(stepLimit) })
  .refine(validGraph);
export type PlanDraft = z.infer<typeof planDraft>;
export const stepCost = z.strictObject({
  key: stepKey,
  priceId: id,
  grantId: id.optional(),
  book,
  maximum: amount,
});
export type StepCost = z.infer<typeof stepCost>;
export const savePlan = z.strictObject({ revision, previous: id.nullable(), draft: planDraft });
export const approvePlan = z.strictObject({ planId: id, confirm: z.literal(true) });
export const releaseStep = z.strictObject({
  planId: id,
  key: stepKey,
  jobId: id,
  confirm: z.literal(true),
  evidenceId: id.optional(),
});
export const proposeKnowledge = z.strictObject({ planId: id, key: stepKey });
const progress = z.object({
  key: stepKey,
  jobId: id,
  state: z.string(),
  messageId: id.nullable(),
  releasedBy: z.string().nullable(),
  evidenceId: id.nullable(),
  knowledgeId: id.nullable(),
});
export const planData = z.object({
  automation: z.object({
    enabled: z.boolean(),
    id: id.nullable(),
    state: automationState,
    calls: z.int().nonnegative(),
    corrections: z.int().nonnegative(),
    unresolved: z.boolean(),
  }),
  revision,
  previous: id.nullable(),
  version: revision,
  approvedBy: z.string().nullable(),
  current: planDraft.nullable(),
  next: planDraft,
  proposedBy: z.string().nullable(),
  costs: z.array(stepCost),
  remaining: z.array(z.object({ book, amount })),
  progress: z.array(progress),
  allowed: z.array(id),
});
export type PlanData = z.infer<typeof planData>;
export const knowledgeHits = z.array(z.object({ id, revision, body: z.string() }));
export const plannerInstruction =
  'Erstelle einen Arbeitsplan als reines JSON ohne Markdown. Format {"goal":"Ziel","steps":[{"key":"build","title":"Titel","result":"Ergebnis","criteria":"Abnahmekriterien","role":"lead","test":false,"requires":[]}]}. Wähle 1 bis 8 Schritte, eindeutige kurze Kleinbuchstaben-Schlüssel und keine Zyklen. requires enthält Schlüssel von Vorgängern. Rollen sind lead, specialist und review. Nutze build für Umsetzung, store für Speicherung und verify für Prüfungen. Setze test für Prüfschritte auf true. Behaupte keine bestandenen Tests.';
export function stepTask(task: string, goal: string, step: PlannedStep) {
  return [
    task,
    'Planziel · ' + goal,
    'Dein Schritt · ' + step.title,
    'Erwartetes Ergebnis · ' + step.result,
    'Abnahmekriterien · ' + step.criteria,
    step.test
      ? 'Schlage Prüfungen vor. Ein Test gilt erst mit menschlicher Bestätigung und Beleg als bestanden.'
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
