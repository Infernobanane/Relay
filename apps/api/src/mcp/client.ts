import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  argumentsSchema,
  topic,
  toolName,
  rule,
  type Topic,
  type Rule,
} from '../../../../libs/contracts/mcp.ts';
import { boundedFetch, type Endpoint } from './network.ts';

const choice = { type: 'string', enum: topic.options };
export const descriptor: Tool = {
  name: toolName,
  description: 'Read one game rule by topic.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  inputSchema: {
    type: 'object',
    properties: { topic: choice },
    required: ['topic'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      topic: choice,
      revision: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,48}$' },
      text: { type: 'string', minLength: 1, maxLength: 4096 },
    },
    required: ['topic', 'revision', 'text'],
    additionalProperties: false,
  },
};
export class SchemaChanged extends Error {}
export class TimedOut extends Error {}
const resultSchema = z.strictObject({
  content: z.tuple([z.strictObject({ type: z.literal('text'), text: z.string() })]),
  structuredContent: rule,
  isError: z.literal(false).optional(),
});
export function checkedResult(data: unknown, expected: Topic) {
  const result = resultSchema.parse(data);
  const output = result.structuredContent;
  if (
    output.topic !== expected ||
    !output.text.trim() ||
    output.text !== result.content[0].text ||
    Buffer.byteLength(output.text) > 4096 ||
    /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(output.text.replace(/[\t\n]/g, ''))
  )
    throw new Error();
  return output;
}
type Invocation = { topic: Topic; authorize: () => Promise<void> };
export async function exchange(
  target: Endpoint,
  timeoutMs: number,
  invocation?: Invocation,
): Promise<Rule | undefined> {
  const client = new Client({ name: 'relay', version: '1.0' }, { capabilities: {} });
  const signal = AbortSignal.timeout(timeoutMs);
  const transport = new StreamableHTTPClientTransport(target.url, {
    fetch: boundedFetch(target, signal),
  });
  const options = { signal, timeout: timeoutMs };
  try {
    await client.connect(transport, options);
    // Compare data only. Do not compile a service-supplied JSON schema.
    const list = await client.request(
      { method: 'tools/list' },
      z.record(z.string(), z.unknown()),
      options,
    );
    if (!isDeepStrictEqual(list, { tools: [descriptor] })) throw new SchemaChanged();
    if (!invocation) return;
    const args = argumentsSchema.parse({ topic: invocation.topic });
    await invocation.authorize();
    signal.throwIfAborted();
    const raw = await client.request(
      { method: 'tools/call', params: { name: toolName, arguments: args } },
      z.record(z.string(), z.unknown()),
      options,
    );
    return checkedResult(raw, args.topic);
  } catch (error) {
    if (signal.aborted) throw new TimedOut();
    throw error;
  } finally {
    await client.close();
  }
}
