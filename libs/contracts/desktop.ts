import * as z from 'zod/v4';

const id = z.uuid();
export const modelId = z.string().regex(/^[A-Za-z0-9._:-]{1,120}$/);
const token = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const toolId = z.string().regex(/^[a-z0-9]{32}$/);
export const inventory = z.strictObject({
  models: z
    .array(z.strictObject({ id: modelId, name: z.string().min(1).max(100) }))
    .min(1)
    .max(150),
  tools: z
    .array(
      z.strictObject({
        id: toolId,
        server: z.string().regex(/^[a-zA-Z0-9_-]{1,36}$/),
        name: z.string().regex(/^[a-zA-Z0-9_.-]{1,96}$/),
      }),
    )
    .max(240),
});
export type Inventory = z.infer<typeof inventory>;
const selected = z.array(toolId).max(24);
const approval = z.strictObject({ id, tool: toolId, args: z.string().min(2).max(8000) });
const output = z.string().max(16000);
const reason = z.enum([
  'connection',
  'limit',
  'model',
  'timeout',
  'interrupted',
  'login',
  'tool',
  'stopped',
]);
export const notices = {
  connection: 'Verbindung unterbrochen. Prüfe vor einem neuen Versuch den Stand in der Anwendung.',
  limit: 'Das Kontingent oder die Ausführungsgrenze wurde erreicht.',
  model:
    'Das Modell konnte die Anfrage nicht abschließen. Prüfe die Modellwahl und Werkzeugunterstützung.',
  timeout: 'Zeitlimit erreicht. Prüfe bereits gestartete Aktionen.',
  interrupted: 'Die Sitzung ist abgelaufen. Starte die Anfrage bei Bedarf erneut.',
  login: 'Melde dich in Relay Desktop erneut mit ChatGPT an.',
  tool: 'Das Werkzeug konnte nicht sicher ausgeführt werden. Prüfe die lokale Konfiguration.',
  stopped: 'Gestoppt. Bereits ausgeführte Aktionen bleiben bestehen.',
} as const;
export type StopReason = z.infer<typeof reason>;
export interface DesktopTurn {
  id: string;
  position: number;
  sessionId: string;
  deadline: number;
  lease?: string;
  text: string;
  calls: string[];
  pending?: z.infer<typeof approval>;
  decision?: 'accept' | 'deny';
}
export const desktopFeed = z.object({
  id,
  model: modelId,
  online: z.boolean(),
  control: z.boolean(),
  error: reason.nullable(),
  turn: z
    .object({
      id,
      text: output,
      phase: z.enum(['waiting', 'writing', 'approval', 'tool']),
      calls: z.array(z.string()),
      pending: approval.extend({ name: z.string() }).optional(),
    })
    .nullable(),
});
export const desktopConfig = z.object({
  endpoint: z.url(),
  device: inventory
    .extend({
      id,
      model: modelId.nullable(),
      enabled: selected,
      online: z.boolean(),
      instructions: z.string(),
      busy: z.boolean(),
    })
    .nullable(),
});
export const settingsAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('pair') }),
  z.strictObject({
    type: z.literal('configure'),
    id,
    model: modelId,
    enabled: selected,
    instructions: z.string().trim().max(2000),
    confirm: z.literal(true),
  }),
  z.strictObject({ type: z.literal('reset'), id }),
  z.strictObject({ type: z.literal('revoke'), id }),
  z.strictObject({ type: z.literal('stop'), id, turn: id }),
  z.strictObject({
    type: z.literal('decide'),
    id,
    turn: id,
    request: id,
    decision: z.enum(['accept', 'deny']),
  }),
]);
export const desktopPair = inventory.extend({ channelId: id, code: token, token });
const turnRef = z.strictObject({ turn: id, lease: token });
export const deviceEvent = z.discriminatedUnion('type', [
  inventory.extend({ type: z.literal('hello') }),
  z.strictObject({ type: z.literal('poll') }),
  turnRef.extend({ type: z.literal('update'), text: output }),
  turnRef.extend({ type: z.literal('ask'), request: approval }),
  turnRef.extend({ type: z.literal('done'), text: output.trim().min(1) }),
  turnRef.extend({ type: z.literal('failed'), reason }),
]);
export type DeviceEvent = z.infer<typeof deviceEvent>;
export const work = z.strictObject({
  type: z.literal('work'),
  turn: id,
  lease: token,
  model: modelId,
  enabled: selected,
  instructions: z.string(),
  context: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() })).min(1),
});
export type Work = z.infer<typeof work>;
export const deviceReply = z.discriminatedUnion('type', [
  work,
  z.strictObject({ type: z.literal('idle') }),
  z.strictObject({ type: z.literal('cancel') }),
  z.strictObject({ type: z.literal('decision'), request: id, decision: z.enum(['accept', 'deny']) }),
]);
