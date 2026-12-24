import * as z from 'zod/v4';
import { id, revision } from './relay.ts';

export const toolName = 'lookup_rule';
export const schemaVersion = 1;
export const topic = z.enum(['inventory', 'storage', 'testing']);
export type Topic = z.infer<typeof topic>;
export const topics: Record<Topic, string> = {
  inventory: 'Inventar',
  storage: 'Speicherung',
  testing: 'Tests',
};
export const argumentsSchema = z.strictObject({ topic });
export const rule = z.strictObject({
  topic,
  revision: z.string().regex(/^[A-Za-z0-9._-]{1,48}$/),
  text: z.string().min(1).max(4096),
});
export type Rule = z.infer<typeof rule>;
const key = z.string().regex(/^[0-9a-f]{64}$/);
export const createGrant = z.strictObject({
  serverKey: key,
  profileId: id,
  version: revision,
  external: z.boolean(),
  dailyLimit: z.int().min(1).max(30),
  timeoutMs: z.int().min(1000).max(8000),
  confirmFree: z.literal(true),
});
export const callRequest = z.strictObject({
  grantId: id,
  entryId: id,
  revision,
  topic,
  requestId: id,
  confirm: z.literal(true),
});
export type CallRequest = z.infer<typeof callRequest>;
export const callState = z.enum(['running', 'succeeded', 'failed', 'timeout', 'changed', 'blocked']);
export type CallState = z.infer<typeof callState>;
export const citation = z.object({
  callId: id,
  tool: z.literal(toolName),
  topic,
  revision: rule.shape.revision,
  durationMs: z.int().nonnegative(),
});
export type Citation = z.infer<typeof citation>;
export const toolSource = z.strictObject({
  kind: z.literal('mcp'),
  id,
  revision: z.null(),
  body: rule.shape.text,
  citation,
  expiresAt: z.iso.datetime(),
});
export type ToolSource = z.infer<typeof toolSource>;
export const mcpStatus = z.object({
  server: z.object({ key, name: z.string(), local: z.boolean() }).nullable(),
  grants: z.array(
    z.object({
      id,
      profileId: id,
      version: revision,
      name: z.string(),
      external: z.boolean(),
      dailyLimit: z.number(),
      used: z.number(),
      timeoutMs: z.number(),
      active: z.boolean(),
    }),
  ),
  calls: z.array(
    z.object({
      id,
      state: callState,
      durationMs: z.number().nullable(),
      createdAt: z.iso.datetime(),
      name: z.string(),
      revision: z.string().nullable(),
    }),
  ),
});
export type McpStatus = z.infer<typeof mcpStatus>;
export const states: Record<CallState, string> = {
  running: 'Läuft',
  succeeded: 'Erfolgreich',
  failed: 'Fehlgeschlagen',
  timeout: 'Zeitlimit erreicht',
  changed: 'Schema geändert',
  blocked: 'Gesperrt',
};
