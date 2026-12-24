import * as z from 'zod/v4';
import { id, revision } from './relay.ts';
import { amount, quote } from './billing.ts';

export const testConnection = {
  key: 'simulation',
  model: 'relay-test-v1',
  capabilities: { text: true, images: false, tools: false },
} as const;
export const connectionInfo = z.strictObject({
  key: z.literal(testConnection.key),
  model: z.literal(testConnection.model),
  capabilities: z.strictObject({
    text: z.literal(true),
    images: z.literal(false),
    tools: z.literal(false),
  }),
});

const text = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine((value) => !value.includes('\0'));
export const agentDraft = z.strictObject({
  name: text(32),
  instructions: text(2000),
  lead: z.boolean(),
});
export const agentChange = agentDraft
  .extend({ version: revision, active: z.boolean() })
  .refine((value) => value.active || !value.lead);
export const agentProfile = agentDraft.extend({
  id,
  version: revision,
  active: z.boolean(),
  connection: connectionInfo,
});
export type AgentProfile = z.infer<typeof agentProfile>;

export const maxSources = 5;
export const previewRequest = z.strictObject({
  profileId: id,
  version: revision,
  revision,
  sourceIds: z
    .array(id.toLowerCase())
    .max(maxSources)
    .refine((ids) => new Set(ids).size === ids.length),
});
export type PreviewRequest = z.infer<typeof previewRequest>;
const previewSource = z.strictObject({
  id,
  body: text(10000),
  kind: z.enum(['message', 'knowledge']),
  revision: revision.nullable(),
});
export const agentContext = z.strictObject({
  profile: agentProfile,
  entryId: id,
  revision,
  task: text(10000),
  sources: z.array(previewSource).max(maxSources),
});
export type AgentContext = z.infer<typeof agentContext>;
export const agentPreview = agentContext.extend({
  id,
  expiresAt: z.iso.datetime(),
  maximumCost: amount,
  quote,
});
export type AgentPreview = z.infer<typeof agentPreview>;
export const simulationResult = z.strictObject({
  text: z.string(),
  usage: z.strictObject({ inputCharacters: z.int().nonnegative() }).nullable(),
});
