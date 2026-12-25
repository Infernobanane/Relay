import * as z from 'zod/v4';
import { id, revision } from './relay.ts';
import { amount, balance, limit } from './billing.ts';
import { provider, liveProvider } from './providers.ts';

export const agentScopes = ['agents:read', 'agents:invoke', 'results:read'] as const;
export const chatScopes = ['chat:read', 'chat:write'] as const;
export const scopes = [...agentScopes, ...chatScopes] as const;
export const identity = z.string().regex(/^[A-Za-z0-9._:@|+~-]{1,160}$/);
export const pendingLink = z.object({
  clientId: identity,
  subject: identity,
  redirectUri: z.url(),
  scopes: z.array(z.enum(scopes)),
  name: z.string(),
});
export const grantRequest = z.strictObject({
  issuer: z.string().min(1),
  resource: z.string().min(1),
  clientId: identity,
  subject: identity,
  profileId: id,
  version: revision,
  invoke: z.boolean(),
  dailyLimit: z.int().min(1).max(50),
  budget: limit,
  perCall: limit,
  confirm: z.literal(true),
});
export const chatName = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._@+-]*$/u);
export const chatGrantRequest = grantRequest
  .pick({ issuer: true, resource: true, clientId: true, subject: true, dailyLimit: true, confirm: true })
  .extend({ name: chatName });
export const decision = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('deny') }),
  z.strictObject({
    action: z.literal('approve'),
    confirmProvider: liveProvider,
    maximum: amount,
    priceId: id,
    confirm: z.literal(true),
  }),
]);
export const clientsStatus = z.object({
  server: z.object({ issuer: z.string(), resource: z.string(), builtin: z.boolean() }).nullable(),
  chats: z.array(
    z.object({
      id,
      name: chatName,
      clientId: identity,
      dailyLimit: z.number(),
      used: z.number(),
      active: z.boolean(),
      expiresAt: z.iso.datetime(),
    }),
  ),
  grants: z.array(
    z.object({
      id,
      profileId: id,
      version: revision,
      clientId: identity,
      subject: identity,
      name: z.string(),
      provider,
      invoke: z.boolean(),
      dailyLimit: z.number(),
      used: z.number(),
      expiresAt: z.iso.datetime(),
      active: z.boolean(),
      balance: balance.nullable(),
    }),
  ),
  pending: z.array(
    z.object({
      id,
      grantId: id,
      text: z.string(),
      instructions: z.string(),
      model: z.string(),
      source: z.string(),
      provider: liveProvider,
      maximum: amount,
      priceId: id,
      expiresAt: z.iso.datetime(),
    }),
  ),
});
export type ClientsStatus = z.infer<typeof clientsStatus>;
export const askRequest = z.strictObject({
  agentId: id.toLowerCase(),
  requestId: id.toLowerCase(),
  text: z
    .string()
    .min(1)
    .max(4000)
    .trim()
    .refine(
      (v) =>
        v.trim().length > 0 && !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(v.replace(/[\t\n\r]/g, '')),
    ),
});
export const readChat = z.strictObject({ chatId: id, after: z.int().min(0).max(2147483647).default(0) });
export const postChat = askRequest.omit({ agentId: true }).extend({ chatId: id });
export type AskRequest = z.infer<typeof askRequest>;
export const resultRequest = z.strictObject({ requestId: id.toLowerCase() });
