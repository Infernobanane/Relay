// Isolated child only. Simulate an HTTPS MCP service without opening a socket.
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { Readable } from 'node:stream';
import { strict as assert } from 'node:assert';
const host = 'model.example.org';
const remoteAddress = '1.1.1.1';
dns.lookup = async (name) => {
  assert.equal(name, host);
  return [{ address: remoteAddress, family: 4 }];
};
https.request = (options, reply) => {
  assert.equal(options.servername, host);
  assert.equal(options.path, '/ai/text');
  assert.equal(options.headers.Authorization, 'Bearer test-token');
  const req = new EventEmitter();
  const socket = new EventEmitter();
  socket.remoteAddress = remoteAddress;
  queueMicrotask(() => {
    req.emit('socket', socket);
    socket.emit('secureConnect');
  });
  req.end = (body) => {
    const { method, id, params } = JSON.parse(body);
    let result;
    switch (method) {
      case 'initialize':
        result = {
          protocolVersion: '2025-03-26',
          serverInfo: { name: 'fake', version: '1' },
          capabilities: { tools: {} },
        };
        break;
      case 'notifications/initialized':
        break;
      case 'tools/list':
        result = {
          tools: [
            {
              name: 'answer',
              inputSchema: {
                type: 'object',
                properties: { prompt: { type: 'string' }, model: { type: 'string' } },
                required: ['prompt', 'model'],
              },
            },
          ],
        };
        break;
      case 'tools/call':
        assert.equal(params.name, 'answer');
        assert.equal(params.arguments.model, 'demo');
        assert.equal(
          params.arguments.prompt,
          'Prüfe die Anforderungen.\n\n' +
            JSON.stringify({ task: 'Entwirf das Inventar mit 30 Plätzen.', sources: [] }),
        );
        result = { content: [{ type: 'text', text: 'Antwort vom MCP-Modell.' }] };
        break;
      default:
        throw new Error('Unbekannter Aufruf');
    }
    const response = Readable.from(
      result ? [Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result }))] : [],
    );
    response.statusCode = result ? 200 : 202;
    response.headers = { 'content-type': 'application/json' };
    reply(response);
  };
  return req;
};
syncBuiltinESMExports();
