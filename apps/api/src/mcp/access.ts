import { createHmac } from 'node:crypto';
import { ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { and, eq, isNull, gt, sql } from 'drizzle-orm';
import {
  mcpServers,
  toolGrants as grants,
  toolCalls as calls,
  session,
  user,
  entries,
} from '../../../../libs/db/schema.ts';
import {
  toolName,
  schemaVersion,
  citation,
  toolSource,
  type CallRequest,
} from '../../../../libs/contracts/mcp.ts';
import { env } from '../config.ts';
import { type Transaction } from '../database.ts';
import { one, channelAccess, ensureWriter } from '../access/permissions.ts';
import { profiles } from '../orchestration/profiles.ts';
import { descriptor } from './client.ts';
import { startDemo } from './demo.ts';
import { endpoint, type Endpoint } from './network.ts';

type Service = { key: string; name: string; target: Endpoint };
let current: Service | undefined;
export async function initializeMcp() {
  const { RELAY_MCP_DEMO: demo, RELAY_MCP_URL: url, RELAY_MCP_TOKEN: token } = env;
  if (demo === 'true' && (url || token))
    throw new Error('MCP-Demo und externer Dienst schließen sich aus.');
  if (demo !== 'true' && !url) return;
  const target = demo === 'true' ? (await startDemo()).target : endpoint(url, token);
  const name = target.local ? 'Lokaler Testdienst' : target.url.href;
  const key = createHmac('sha256', env.BETTER_AUTH_SECRET)
    .update(JSON.stringify([name, target.token, descriptor, schemaVersion]))
    .digest('hex');
  current = { key, name, target };
}
export function service() {
  if (!current) throw new NotFoundException();
  return current;
}
export function serviceInfo() {
  return current ? { key: current.key, name: current.name, local: current.target.local } : null;
}
export class McpError extends HttpException {
  constructor(code: 'failed' | 'changed' | 'timeout' | 'limit') {
    const reasons = {
      failed: 'Der MCP-Dienst ist nicht erreichbar oder hat eine ungültige Antwort geliefert.',
      changed: 'Das Werkzeug hat sich geändert. Der Owner muss die Freigabe erneut prüfen.',
      timeout: 'Der MCP-Dienst hat das Zeitlimit überschritten.',
      limit: 'Das Tageslimit für dieses Werkzeug ist erreicht. Neue Aufrufe sind ab 00:00 UTC möglich.',
    };
    super(
      reasons[code],
      code === 'limit' ? 429 : code === 'changed' ? 409 : code === 'timeout' ? 504 : 502,
    );
  }
}
export type Actor = { id: string; sessionId: string };
export type Grant = typeof grants.$inferSelect;
export type Call = typeof calls.$inferSelect;
export async function requireGrant(
  tx: Transaction,
  channelId: string,
  grantId: string,
  external = false,
) {
  const { grant } = one(
    await tx
      .select({ grant: grants })
      .from(grants)
      .innerJoin(mcpServers, eq(mcpServers.id, grants.serverId))
      .where(
        and(
          eq(grants.id, grantId),
          eq(grants.channelId, channelId),
          isNull(grants.revokedAt),
          eq(mcpServers.fingerprint, service().key),
          eq(grants.tool, toolName),
          eq(grants.schemaVersion, schemaVersion),
        ),
      ),
  );
  const profile = one(
    (await profiles(tx, grant.projectId)).filter(
      (p) => p.id === grant.profileId && p.version === grant.version,
    ),
  );
  if ((external || profile.connection.key !== 'simulation') && !grant.external)
    throw new ForbiddenException();
  return grant;
}
export async function authorizeCall(
  tx: Transaction,
  actor: Actor,
  channelId: string,
  data: CallRequest,
) {
  ensureWriter((await channelAccess(actor.id, channelId, tx)).role);
  one(
    await tx
      .select({ id: session.id })
      .from(session)
      .innerJoin(user, eq(session.userId, user.id))
      .where(
        and(
          eq(session.id, actor.sessionId),
          eq(session.userId, actor.id),
          gt(session.expiresAt, sql`clock_timestamp()`),
          eq(user.blocked, false),
        ),
      ),
  );
  one(
    await tx
      .select({ id: entries.id })
      .from(entries)
      .where(
        and(
          eq(entries.id, data.entryId),
          eq(entries.channelId, channelId),
          eq(entries.revision, data.revision),
          eq(entries.kind, 'task'),
        ),
      ),
  );
  return requireGrant(tx, channelId, data.grantId);
}
export function sourceRef(call: Call) {
  return citation.parse({
    callId: call.id,
    tool: toolName,
    revision: call.sourceRevision,
    durationMs: call.durationMs,
    topic: call.topic,
  });
}
export function source(call: Call) {
  if (!call.body || !call.expiresAt || call.expiresAt.getTime() <= Date.now())
    throw new NotFoundException();
  return toolSource.parse({
    id: call.id,
    kind: 'mcp',
    revision: null,
    citation: sourceRef(call),
    body: call.body,
    expiresAt: call.expiresAt.toISOString(),
  });
}
export async function checkedCall(tx: Transaction, channelId: string, id: string, external = false) {
  const call = one(
    await tx
      .select()
      .from(calls)
      .where(and(eq(calls.channelId, channelId), eq(calls.id, id), eq(calls.state, 'succeeded'))),
  );
  const grant = await requireGrant(tx, channelId, call.grantId, external);
  return { call, grant };
}
export async function selectedTool(
  tx: Transaction,
  channelId: string,
  entryId: string,
  selection: {
    userId: string;
    sessionId: string;
    revision: number;
    profileId: string;
    version: number;
    mcpCallId?: string | null;
  },
  external: boolean,
) {
  if (!selection.mcpCallId) return [];
  const { call, grant } = await checkedCall(tx, channelId, selection.mcpCallId, external);
  if (
    call.userId !== selection.userId ||
    call.sessionId !== selection.sessionId ||
    call.entryId !== entryId ||
    call.revision !== selection.revision ||
    grant.profileId !== selection.profileId ||
    grant.version !== selection.version
  )
    throw new NotFoundException();
  return [source(call)];
}
export async function revoke(tx: Transaction, id: string) {
  await tx
    .update(grants)
    .set({ revokedAt: new Date() })
    .where(and(eq(grants.id, id), isNull(grants.revokedAt)));
  await tx.update(calls).set({ body: null }).where(eq(calls.grantId, id));
}
