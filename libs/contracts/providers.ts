import * as z from 'zod/v4';

export const apiProvider = z.enum(['openai', 'anthropic', 'gemini']);
export type ApiProvider = z.infer<typeof apiProvider>;
export const liveProvider = z.enum([...apiProvider.options, 'mcp']);
export type LiveProvider = z.infer<typeof liveProvider>;
export const provider = z.enum(['simulation', ...liveProvider.options]);
export type Provider = z.infer<typeof provider>;
// Candidate text models only. The key-specific catalog and an active tariff
// are checked server-side before a new model can be assigned.
export const openAiModel = z
  .string()
  .max(128)
  .regex(/^(?:(?:chat)?gpt-[a-zA-Z0-9._-]+|o[1-9][a-zA-Z0-9._-]*)$/)
  .refine(
    (id) =>
      !/(audio|image|video|transcribe|realtime|embedding|moderation|search|tts|diarize|deep-research)/i.test(
        id,
      ),
  );
export const openAiModels = z.array(openAiModel).max(500);
export const providerStatus = z.strictObject({
  configured: z.boolean(),
  priced: z.boolean(),
  models: openAiModels.optional(),
  enabled: z.boolean(),
});

// Defaults for existing profiles. Credentials never enter the catalog.
export const catalog = {
  mcp: {
    name: 'MCP-Modell',
    model: 'mcp-text',
    pricing: '',
    maxOutput: 10000,
    variable: '',
  },
  simulation: {
    name: 'Simulation',
    model: 'relay-test-v1',
    pricing: 'Lokaler Testtarif',
    maxOutput: 2000,
  },
  openai: {
    name: 'OpenAI',
    model: 'gpt-4.1-mini-2025-04-14',
    pricing: 'https://openai.com/api/pricing/',
    maxOutput: 1024,
    variable: 'RELAY_OPENAI_API_KEY',
  },
  anthropic: {
    name: 'Anthropic',
    model: 'claude-haiku-4-5-20251001',
    pricing: 'https://platform.claude.com/docs/en/about-claude/pricing',
    maxOutput: 1024,
    variable: 'RELAY_ANTHROPIC_API_KEY',
  },
  gemini: {
    name: 'Google Gemini',
    model: 'gemini-3.8-flash',
    pricing: 'https://ai.google.dev/gemini-api/docs/pricing',
    maxOutput: 1024,
    variable: 'RELAY_GEMINI_API_KEY',
  },
} as const;
export function modelName(model: string) {
  return Object.values(catalog).find((c) => c.model === model)?.name ?? model;
}
export function connection<K extends Provider>(key: K) {
  return {
    key,
    model: catalog[key].model,
    capabilities: { text: true, images: false, tools: false },
  } as const;
}
