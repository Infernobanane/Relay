import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { eq } from 'drizzle-orm';
import { members } from '../../../../libs/db/schema.ts';
import { db } from '../database.ts';
import { address } from '../config.ts';
import { channelAccess } from '../access/permissions.ts';
import { requireUser } from '../identity/auth.ts';

interface Subscription {
  projectId: string;
  channelId: string;
  userId: string;
  sessionId: string;
  req: IncomingMessage;
}
const clients = new Map<WebSocket, Subscription>();
export function disconnect(id: string, sessionId?: string) {
  for (const [client, sub] of clients) {
    if (sub.userId === id && (!sessionId || sub.sessionId === sessionId)) {
      clients.delete(client);
      client.close(4003);
    }
  }
}
// Send only invalidations. Every actual read is checked again by the REST API.
export function notify(channelId: string) {
  for (const [client, sub] of clients) {
    if (sub.channelId === channelId) void validate(client, sub, 'refresh');
  }
}
export async function notifyTeam(userId: string) {
  if (!clients.size) return;
  const projects = await db
    .select({ id: members.projectId })
    .from(members)
    .where(eq(members.userId, userId));
  const ids = new Set(projects.map((project) => project.id));
  for (const [client, sub] of clients) {
    if (ids.has(sub.projectId)) void validate(client, sub, 'team');
  }
}
export function notifyAgents(projectId: string) {
  for (const [client, sub] of clients) {
    if (sub.projectId === projectId) void validate(client, sub, 'agents');
  }
}
export function notifyRuns(channelId: string) {
  for (const [client, sub] of clients) {
    if (sub.channelId === channelId) void validate(client, sub, 'runs');
  }
}
async function validate(
  client: WebSocket,
  sub: Subscription,
  notify?: 'refresh' | 'agents' | 'runs' | 'team',
) {
  try {
    const person = await requireUser(sub.req);
    if (person.sessionId !== sub.sessionId) throw new Error();
    const { role } = await channelAccess(person.id, sub.channelId);
    if ((notify === 'agents' || notify === 'runs') && role === 'guest') return;
    if (clients.has(client)) {
      if (notify) client.send(notify);
      else client.ping();
    }
  } catch {
    clients.delete(client);
    client.close(4003);
  }
}
export function attachLive(server: Server) {
  const live = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', (req, socket, head) => {
    const path = req.url ?? '';
    const channelId = path.startsWith(address.prefix + '/')
      ? /^\/api\/v1\/live\/([a-f0-9-]+)$/.exec(path.slice(address.prefix.length))?.[1]
      : undefined;
    if (!channelId || !address.origins.includes(req.headers.origin ?? '')) {
      socket.destroy();
      return;
    }
    socket.on('error', () => socket.destroy());
    void requireUser(req)
      .then(async (person) => {
        const { projectId } = await channelAccess(person.id, channelId);
        live.handleUpgrade(req, socket, head, (client) => {
          clients.set(client, {
            req,
            userId: person.id,
            sessionId: person.sessionId,
            channelId,
            projectId,
          });
          client.on('close', () => clients.delete(client));
          client.on('error', () => client.terminate());
          client.send('refresh');
        });
      })
      .catch(() => socket.destroy());
  });
  setInterval(() => {
    for (const [client, sub] of clients) void validate(client, sub);
  }, 30000).unref();
}
