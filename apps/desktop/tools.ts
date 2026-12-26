import { createHash, createHmac } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { NamespaceTool } from 'openai/resources/responses/responses';
import { z } from 'zod';
import { inventory, type Inventory } from '../../libs/contracts/desktop.ts';

const server = z.union([
  z.strictObject({
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).optional(),
  }),
  z.strictObject({
    url: z.url().refine((value) => {
      const url = new URL(value);
      return (
        !url.password &&
        !url.username &&
        !url.hash &&
        (url.protocol === 'https:' ||
          (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
      );
    }),
    headers: z.record(z.string(), z.string()).optional(),
  }),
]);
export const config = z.strictObject({
  mcpServers: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,36}$/), server),
});
type Entry = {
  client: Client;
  schema: Tool;
  descriptor: Inventory['tools'][number];
  fingerprint: string;
};
function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
}

async function list(client: Client, signal?: AbortSignal) {
  const tools: Tool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 12; page++) {
    const result = await client.listTools({ cursor }, { signal, timeout: 12000 });
    tools.push(...result.tools);
    if (tools.length > 240) throw new Error('tools');
    cursor = result.nextCursor;
    if (!cursor) return tools;
  }
  throw new Error('tools');
}

// Only locally installed configuration can start a program or specify an endpoint.
// Both the target and the MCP contract are part of the approval identity.
export class Tools {
  private readonly clients: Client[] = [];
  private readonly entries = new Map<string, Entry>();
  async connect(input: unknown, key: string) {
    const settings = config.parse(input);
    for (const [name, target] of Object.entries(settings.mcpServers)) {
      const client = new Client({ name: 'relay-desktop', version: '1.0' });
      this.clients.push(client);
      const transport =
        'command' in target
          ? new StdioClientTransport({ ...target, stderr: 'ignore' })
          : new StreamableHTTPClientTransport(new URL(target.url), {
              requestInit: { headers: target.headers, redirect: 'error' },
            });
      await client.connect(transport, { timeout: 15000 });
      const names = new Set<string>();
      for (const schema of await list(client)) {
        if (names.has(schema.name)) throw new Error('tools');
        names.add(schema.name);
        if (!/^[a-zA-Z0-9_.-]{1,96}$/.test(schema.name) || JSON.stringify(schema).length > 32000)
          continue;
        // A credential in the local target must not yield a public, guessable hash.
        const id = createHmac('sha256', key)
          .update(JSON.stringify([name, target, schema]))
          .digest('hex')
          .slice(0, 32);
        const descriptor = { id, name: schema.name, server: name };
        this.entries.set(id, { client, schema, descriptor, fingerprint: fingerprint(schema) });
      }
    }
    return inventory.shape.tools.parse(Array.from(this.entries.values(), (e) => e.descriptor));
  }
  select(enabled: string[]) {
    const functions: NamespaceTool.Function[] = [];
    const mapping = new Map<string, Entry>();
    for (const id of enabled) {
      const entry = this.entries.get(id);
      if (!entry) throw new Error('tools');
      const label = entry.descriptor.server + '_' + entry.descriptor.name;
      const name = 't' + mapping.size + '_' + label.replaceAll('.', '_').slice(0, 54);
      mapping.set(name, entry);
      functions.push({
        type: 'function',
        name,
        description: (entry.schema.description ?? label).slice(0, 1500),
        parameters: entry.schema.inputSchema,
        strict: false,
      });
    }
    if (JSON.stringify(functions).length > 100000) throw new Error('tools');
    const namespace: NamespaceTool = {
      type: 'namespace',
      name: 'relay',
      description: 'Tools selected by the user on this device.',
      tools: functions,
    };
    return {
      definitions: functions.length ? [namespace] : [],
      resolve: (name: string) => mapping.get(name)?.descriptor.id,
      run: async (name: string, args: Record<string, unknown>, signal: AbortSignal) => {
        const entry = mapping.get(name);
        if (!entry) throw new Error('tools');
        const matches = (await list(entry.client, signal)).filter((t) => t.name === entry.schema.name);
        if (matches.length !== 1 || fingerprint(matches[0]) !== entry.fingerprint)
          throw new Error('tools');
        signal.throwIfAborted();
        const result = await entry.client.callTool(
          { name: entry.schema.name, arguments: args },
          undefined,
          { signal, timeout: 60000 },
        );
        const text = z
          .array(z.unknown())
          .parse(result.content)
          .flatMap((item) => {
            const parsed = z.object({ type: z.literal('text'), text: z.string() }).safeParse(item);
            return parsed.success ? [parsed.data.text] : [];
          });
        const output = JSON.stringify(result.structuredContent ?? text);
        return JSON.stringify({
          isError: !!result.isError,
          data: output.slice(0, 12000),
          truncated: output.length > 12000,
        });
      },
    };
  }
  async close() {
    await Promise.allSettled(this.clients.map((c) => c.close()));
  }
}
