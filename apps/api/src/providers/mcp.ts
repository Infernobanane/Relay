import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import {
  fieldName,
  toolChoice,
  type McpBinding,
  type ToolChoice,
} from '../../../../libs/contracts/integrations.ts';
import { boundedFetch, type Endpoint } from '../mcp/network.ts';
import type { AgentContext } from '../../../../libs/contracts/agents.ts';
import type { Generation } from './generation.ts';

// Inspect data only. Do not execute schemas or instructions supplied by a tool.
const advertised = z.object({
  name: toolChoice.shape.name,
  annotations: z.object({ destructiveHint: z.boolean().optional() }).optional(),
  inputSchema: z.object({
    type: z.literal('object'),
    properties: z.record(z.string(), z.unknown()),
    required: z.array(fieldName).default([]),
  }),
});
export function candidates(list: unknown) {
  const { tools } = z.object({ tools: z.array(z.unknown()).max(512) }).parse(list);
  const choices: ToolChoice[] = [];
  for (const item of tools) {
    const parsed = advertised.safeParse(item);
    if (!parsed.success || parsed.data.annotations?.destructiveHint) continue;
    const {
      name,
      inputSchema: { properties, required },
    } = parsed.data;
    const fields = Object.entries(properties)
      .filter(([field, schema]) => {
        if (!fieldName.safeParse(field).success) return false;
        const t = z.object({ type: z.string() }).safeParse(schema);
        return (
          t.success && (t.data.type === 'string' || (field === 'messages' && t.data.type === 'array'))
        );
      })
      .map(([field]) => field);
    const inputs = required.filter((key) => key !== 'model');
    if (
      inputs.length > 1 ||
      !fields.some((f) => f !== 'model') ||
      required.some((key) => !fields.includes(key))
    )
      continue;
    const fingerprint = createHash('sha256').update(JSON.stringify(item)).digest('hex');
    choices.push({
      name,
      messagesArray: z.object({ type: z.literal('array') }).safeParse(properties['messages']).success,
      fields: fields.filter((f) => !inputs.length || f === inputs[0] || f === 'model'),
      required,
      fingerprint,
    });
  }
  return choices.filter((c) => choices.filter((v) => v.name === c.name).length === 1);
}
export function matches(tool: ToolChoice, config: McpBinding) {
  return (
    tool.name === config.tool &&
    tool.fingerprint === config.fingerprint &&
    config.field !== 'model' &&
    tool.fields.includes(config.field) &&
    (!config.model || tool.fields.includes('model')) &&
    tool.required.every((k) => k === config.field || (k === 'model' && !!config.model))
  );
}
async function withClient<T>(
  target: Endpoint,
  signal: AbortSignal,
  operation: (client: Client, list: ToolChoice[]) => Promise<T>,
) {
  const client = new Client({ name: 'relay', version: '1.0' }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(target.url, {
    fetch: boundedFetch(target, signal, true),
  });
  try {
    await client.connect(transport, { signal, timeout: 10000 });
    const tools: unknown[] = [];
    const page = z.object({
      tools: z.array(z.unknown()).max(512),
      nextCursor: z.string().min(1).max(2048).optional(),
    });
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const result = await client.request(
        { method: 'tools/list', params: cursor ? { cursor } : {} },
        page,
        { signal, timeout: 10000 },
      );
      tools.push(...result.tools);
      if (tools.length > 512) throw new Error('Too many tools');
      cursor = result.nextCursor;
      if (cursor) {
        if (seen.has(cursor) || seen.size >= 4) throw new Error('Invalid tool pagination');
        seen.add(cursor);
      }
    } while (cursor);
    return await operation(client, candidates({ tools }));
  } finally {
    await client.close();
  }
}
export const discoverTools = (target: Endpoint) =>
  withClient(target, AbortSignal.timeout(10000), (_, list) => Promise.resolve(list));

export async function generateMcp(
  target: Endpoint,
  binding: McpBinding,
  input: AgentContext,
  stop: AbortSignal,
  authorize: () => Promise<boolean>,
): Promise<Generation> {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(20000)]);
  let sent = false;
  try {
    return await withClient<Generation>(target, signal, async (client, list) => {
      const chosen = list.find((tool) => matches(tool, binding));
      if (!chosen || !(await authorize())) return { reason: 'mcp_changed', outcome: 'release' };
      const instructions = input.profile.instructions;
      const request = JSON.stringify({ task: input.task, sources: input.sources.map((s) => s.body) });
      const prompt =
        binding.field === 'messages' && chosen.messagesArray
          ? [
              { role: 'system', content: instructions },
              { role: 'user', content: request },
            ]
          : instructions + '\n\n' + request;
      const args = { [binding.field]: prompt, ...(binding.model ? { model: binding.model } : {}) };
      signal.throwIfAborted();
      sent = true;
      const data = await client.request(
        { method: 'tools/call', params: { name: binding.tool, arguments: args } },
        z.object({
          isError: z.literal(false).optional(),
          content: z.array(z.object({ type: z.literal('text'), text: z.string() })).min(1),
        }),
        { signal, timeout: 20000 },
      );
      const text = data.content
        .map((c) => c.text)
        .join('\n')
        .trim();
      if (!text || text.length > 10000 || text.includes('\0')) throw new Error();
      const inputCharacters = [instructions, input.task, ...input.sources.map((s) => s.body)].reduce(
        (n, s) => n + Array.from(s).length,
        0,
      );
      // The ledger uses the explicitly agreed flat fee, not a fictional token count.
      return {
        reason: 'mcp_completed',
        output: { text, usage: { inputCharacters } },
        outcome: { input: 0, output: 0 },
      };
    });
  } catch {
    return {
      reason: signal.aborted ? 'mcp_aborted' : 'mcp_unavailable',
      outcome: sent ? 'unknown' : 'release',
    };
  }
}
