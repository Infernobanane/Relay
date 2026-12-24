import { createServer } from 'node:http';
import { once } from 'node:events';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { argumentsSchema, toolName, type Topic } from '../../../../libs/contracts/mcp.ts';
import { descriptor } from './client.ts';
import type { Endpoint } from './network.ts';

const rules: Record<Topic, string> = {
  inventory:
    'Gleiche Gegenstände belegen gemeinsam einen Platz. Ein volles Inventar darf beim Hinzufügen keine vorhandenen Gegenstände verlieren.',
  storage: 'Speichere pro Stapel die Gegenstands-ID und die Anzahl. Prüfe beides beim Laden.',
  testing:
    'Prüfe die letzte freie Position, ein volles Inventar und den ersten Gegenstand über dem Limit.',
};
// The opt-in demo has no access to Relay data or credentials and no public port.
export async function startDemo() {
  const http = createServer((req, res) => {
    if (
      req.method !== 'POST' ||
      req.url !== '/mcp' ||
      req.headers.origin ||
      req.headers.authorization ||
      !req.headers['content-length'] ||
      Number(req.headers['content-length']) > 4096
    ) {
      res.writeHead(400).end();
      return;
    }
    const server = new Server(
      { name: 'relay-rule-demo', version: '1.0' },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [descriptor] }));
    server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      if (params.name !== toolName) throw new Error();
      const { topic } = argumentsSchema.parse(params.arguments);
      const text = rules[topic];
      return {
        content: [{ type: 'text', text }],
        structuredContent: { topic, text, revision: 'demo-1' },
      };
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once('close', () => void server.close());
    void server
      .connect(transport)
      .then(() => transport.handleRequest(req, res))
      .catch(() => res.destroy());
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error();
  const target: Endpoint = {
    url: new URL('http://127.0.0.1:' + address.port + '/mcp'),
    token: '',
    local: true,
  };
  return { target, http };
}
