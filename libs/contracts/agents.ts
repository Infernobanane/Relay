import * as z from 'zod/v4';
import { id, revision } from './relay.ts';
import { fileSelection, reference } from './github.ts';
import { toolSource } from './mcp.ts';
import { stepKey } from './plans.ts';
import { amount, quote } from './billing.ts';

import { catalog, connection, openAiModel, provider, type Provider } from './providers.ts';

export const testConnection = connection('simulation');
export const openAIConnection = connection('openai');
function info<K extends Provider>(key: K) {
  return z.strictObject({
    key: z.literal(key),
    model: z.literal(catalog[key].model),
    capabilities: z.strictObject({
      text: z.literal(true),
      images: z.literal(false),
      tools: z.literal(false),
    }),
  });
}
export const connectionInfo = z.discriminatedUnion('key', [
  info('simulation'),
  info('openai').extend({ model: openAiModel }),
  info('anthropic'),
  info('gemini'),
  info('mcp'),
]);
const text = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine((value) => !value.includes('\0'));
export const agentDraft = z.strictObject({
  provider: provider.optional(),
  openaiModel: openAiModel.optional(),
  name: text(32),
  instructions: text(2000),
  lead: z.boolean(),
});
export const agentChange = agentDraft
  .extend({ version: revision, active: z.boolean() })
  .refine((value) => value.active || !value.lead);
export const agentProfile = agentDraft.omit({ provider: true, openaiModel: true }).extend({
  id,
  version: revision,
  active: z.boolean(),
  connection: connectionInfo,
});
export type AgentProfile = z.infer<typeof agentProfile>;

export const maxSources = 5;
export const previewRequest = z
  .strictObject({
    github: fileSelection.optional(),
    mcpCallId: id.optional(),
    propose: z.boolean().optional(),
    planId: id.nullable().optional(),
    planKey: stepKey.nullable().optional(),
    profileId: id,
    version: revision,
    revision,
    sourceIds: z
      .array(id.toLowerCase())
      .max(maxSources)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .refine(
    (data) =>
      data.sourceIds.length + (data.github?.files.length ?? 0) + (data.mcpCallId ? 1 : 0) <= maxSources,
  )
  .refine((data) => !!data.planId === !!data.planKey && !(data.planId && data.propose));
export type PreviewRequest = z.infer<typeof previewRequest>;
const previewSource = z.union([
  toolSource,
  z.strictObject({
    id,
    body: text(10000),
    kind: z.enum(['message', 'knowledge', 'handoff']),
    revision: revision.nullable(),
  }),
  z.strictObject({
    id: z.string(),
    body: z.string().min(1).max(8192),
    kind: z.literal('github'),
    revision: z.null(),
    file: reference,
  }),
]);
export const agentContext = z.strictObject({
  profile: agentProfile,
  entryId: id,
  revision,
  task: text(13000),
  propose: z.boolean().optional(),
  stepTitle: z.string().optional(),
  testStep: z.boolean().optional(),
  sources: z.array(previewSource).max(maxSources + 7),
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
