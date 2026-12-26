import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { appendFileSync } from 'node:fs';
import { z } from 'zod';
const server = new McpServer({ name: 'Atelier', version: '1' });
server.registerTool('inspect', { inputSchema: { scene: z.string() } }, ({ scene }) => {
  appendFileSync(process.argv[2], scene + '\n');
  return { content: [{ type: 'text', text: 'Würfel' }] };
});
server.registerTool('other', { inputSchema: {} }, () => ({
  content: [{ type: 'text', text: 'Nicht freigegeben' }],
}));
await server.connect(new StdioServerTransport());
