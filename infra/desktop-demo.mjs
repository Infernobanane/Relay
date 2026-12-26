import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'Relay Demo', version: '1.0' });
const palettes = {
  Meer: ['#002D40', '#087E8B', '#A3F7E5'],
  Wald: ['#183A1D', '#4E6C50', '#F0A04B'],
};
server.registerTool(
  'palette',
  {
    description: 'Lies drei Farben der Beispielpalette Meer oder Wald. Keine Dateien oder Änderungen.',
    inputSchema: { name: z.enum(['Meer', 'Wald']) },
  },
  ({ name }) => ({ content: [{ type: 'text', text: palettes[name].join(', ') }] }),
);
await server.connect(new StdioServerTransport());
