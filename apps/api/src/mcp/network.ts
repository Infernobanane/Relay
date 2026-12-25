import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import ipaddr from 'ipaddr.js';
import { z } from 'zod';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';

export type Endpoint = { url: URL; token: string; local: boolean };

export function publicAddress(address: string) {
  if (!isIP(address) || address.includes('%') || address === '168.63.129.16') return false;
  const ip = ipaddr.parse(address);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || (ip.toByteArray()[0]! & 0xe0) === 0x20);
}

export function endpoint(raw: string, token: string, model = false): Endpoint {
  // Keep the raw configuration out of URL parse errors in startup logs.
  if (!URL.canParse(raw)) throw new Error('Invalid MCP service');
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    url.href !== raw ||
    !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/.test(url.hostname) ||
    /\.(?:localhost|local|internal|home|lan|arpa)$/.test(url.hostname) ||
    !(
      model ? /^\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_.-]*$/ : /^\/(?:[A-Za-z0-9_-]+\/)*mcp$/
    ).test(url.pathname) ||
    (token && !/^[\x21-\x7e]{1,2048}$/.test(token))
  )
    throw new Error('Invalid MCP service');
  return { url, token, local: false };
}
async function resolve(target: Endpoint, model: boolean) {
  if (target.local) {
    if (target.url.href !== 'http://127.0.0.1:' + target.url.port + '/mcp' || target.token)
      throw new Error();
    return '127.0.0.1';
  }
  const { url } = endpoint(target.url.href, target.token, model);
  const addresses = await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address))) throw new Error();
  return addresses[0]!.address;
}

// Resolve once per operation. Connect to that exact address with the approved
// TLS hostname. No proxy, redirects, SSE subscriptions or auth discovery.
export function boundedFetch(target: Endpoint, deadline: AbortSignal, model = false): FetchLike {
  const limit = model ? 256 * 1024 : 32768;
  let sessionId: string | undefined;
  let pin: Promise<string> | undefined;
  let extraPages = model ? 4 : 0;
  const sequence = ['initialize', 'notifications/initialized', 'tools/list', 'tools/call'];
  return async (url, init) => {
    if (String(url) !== target.url.href) throw new Error();
    if (init?.method === 'GET') return new Response(null, { status: 405 });
    if (
      init?.method !== 'POST' ||
      typeof init.body !== 'string' ||
      Buffer.byteLength(init.body) > (model ? 128 * 1024 : 4096)
    )
      throw new Error();
    const body = init.body;
    const message = z
      .object({ method: z.string(), id: z.number().optional() })
      .parse(JSON.parse(body) as unknown);
    if (message.method === 'tools/list' && sequence[0] === 'tools/call' && extraPages > 0) extraPages--;
    else if (message.method !== sequence.shift()) throw new Error();
    const signal = init.signal ? AbortSignal.any([deadline, init.signal]) : deadline;
    const address = await (pin ??= resolve(target, model));
    signal.throwIfAborted();
    const headers = new Headers(init.headers);
    const { hostname, host, pathname, port } = target.url;
    return new Promise<Response>((accept, reject) => {
      const send = target.local ? http : https;
      const request = send(
        {
          hostname: address,
          port: target.local ? Number(port) : 443,
          servername: hostname,
          rejectUnauthorized: true,
          agent: false,
          method: 'POST',
          path: pathname,
          signal,
          maxHeaderSize: 8192,
          headers: {
            Host: host,
            Accept: 'application/json, text/event-stream',
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            ...(headers.has('mcp-protocol-version')
              ? { 'MCP-Protocol-Version': headers.get('mcp-protocol-version')! }
              : {}),
            ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
            ...(target.token ? { Authorization: 'Bearer ' + target.token } : {}),
          },
        },
        (res) => {
          const fail = () => {
            res.destroy();
            reject(new Error('Invalid MCP response'));
          };
          const session = res.headers['mcp-session-id'];
          const mime = res.headers['content-type']?.split(';')[0]?.trim();
          const stream = model && mime === 'text/event-stream';
          const notification = message.method === 'notifications/initialized';
          if (
            res.statusCode !== (notification ? 202 : 200) ||
            res.headers['content-encoding'] ||
            (session !== undefined &&
              (!model ||
                typeof session !== 'string' ||
                !/^[\x21-\x7e]{1,256}$/.test(session) ||
                (message.method !== 'initialize' && session !== sessionId))) ||
            (!notification && !stream && mime !== 'application/json') ||
            Number(res.headers['content-length']) > limit
          ) {
            fail();
            return;
          }
          if (typeof session === 'string') sessionId = session;
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('error', reject);
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > limit) {
              fail();
              return;
            }
            chunks.push(chunk);
          });
          res.once('end', () => {
            try {
              if (notification) {
                accept(new Response(null, { status: 202 }));
                return;
              }
              const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
              if (stream) {
                accept(new Response(raw, { headers: { 'content-type': 'text/event-stream' } }));
                return;
              }
              const reply = z
                .strictObject({
                  jsonrpc: z.literal('2.0'),
                  id: z.number(),
                  result: z.record(z.string(), z.unknown()),
                })
                .parse(JSON.parse(raw) as unknown);
              if (reply.id !== message.id) throw new Error();
              accept(Response.json(reply));
            } catch {
              fail();
            }
          });
        },
      );
      request.on('error', reject);
      request.once('socket', (socket) => {
        socket.once(target.local ? 'connect' : 'secureConnect', () => {
          if (
            !socket.remoteAddress ||
            ipaddr.process(socket.remoteAddress).toString() !== ipaddr.process(address).toString()
          ) {
            request.destroy(new Error('Unexpected MCP destination'));
            return;
          }
          request.end(body);
        });
      });
    });
  };
}
