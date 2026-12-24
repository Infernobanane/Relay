import * as z from 'zod/v4';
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
export const startStep = prepareRun.extend({
  planVersion: revision,
  attempt: revision,
  confirmOpenAI: z.literal(true).optional(),
  publishToChannel: z.boolean().default(false),
});
export const stopRun = z.strictObject({ jobId: id });
export const receipt = z.strictObject({ jobId: id, state: jobState, attempt: revision });
export const runPlan = z.strictObject({
  runId: id,
  stepId: id,
  planVersion: revision,
  latest: receipt.nullable(),
});
export type RunPlan = z.infer<typeof runPlan>;
export const runRecord = receipt.extend({
  billing: z
    .object({ book, state: bookingState, maximum: amount, actual: amount.nullable() })
    .nullable(),
  failure: z.string().nullable(),
  stepName: z.string().optional(),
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
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  result: z.string().nullable(),
  inputCharacters: z.int().nonnegative().nullable(),
});
export type RunRecord = z.infer<typeof runRecord>;
