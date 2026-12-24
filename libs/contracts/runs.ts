import * as z from 'zod/v4';
import { liveProvider } from './providers.ts';
import { id, revision } from './relay.ts';
import { amount, book, bookingState } from './billing.ts';

export const jobState = z.enum([
  'queued',
  'claimed',
  'dispatching',
  'stopping',
  'succeeded',
  'cancelled',
  'blocked',
  'failed',
  'uncertain',
]);
export type JobState = z.infer<typeof jobState>;
export function isPending(state: JobState) {
  return state === 'queued' || state === 'claimed' || state === 'dispatching' || state === 'stopping';
}

export const prepareRun = z.strictObject({ previewId: id });
export const startStep = prepareRun
  .extend({
    planVersion: revision,
    attempt: revision,
    confirmProvider: liveProvider.optional(),
    confirmOpenAI: z.literal(true).optional(),
    publishToChannel: z.boolean().default(false),
  })
  .refine((value) => !(value.confirmOpenAI && value.confirmProvider));
export const stopRun = z.strictObject({ jobId: id });
export const receipt = z.strictObject({ jobId: id, state: jobState, attempt: revision });
export const runPlan = z.strictObject({
  runId: id,
  stepId: id,
  planVersion: revision,
  latest: receipt.nullable(),
});
export type RunPlan = z.infer<typeof runPlan>;
export const review = z.strictObject({
  quality: z.int().min(1).max(5),
  evidence: z.enum(['supported', 'partial', 'unsupported', 'none']),
});
export type Review = z.infer<typeof review>;
export const runRecord = receipt.extend({
  billing: z
    .object({ book, state: bookingState, maximum: amount, actual: amount.nullable() })
    .nullable(),
  failure: z.string().nullable(),
  stepName: z.string().optional(),
  comparisonId: id.nullable(),
  durationMs: z.number().nonnegative().nullable(),
  review: review.nullable(),
  messageId: id.nullable(),
  withheld: z.boolean(),
  runId: id,
  stepId: id,
  entryId: id,
  revision,
  profileName: z.string(),
  version: revision,
  model: z.string(),
  startedBy: z.string(),
  sourceIds: z.array(id),
  hasTool: z.boolean().default(false),
  githubCount: z.int().nonnegative().default(0),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  result: z.string().nullable(),
  inputCharacters: z.int().nonnegative().nullable(),
});
export type RunRecord = z.infer<typeof runRecord>;
