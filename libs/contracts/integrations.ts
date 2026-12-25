import * as z from 'zod/v4';
import { id } from './relay.ts';
import { apiProvider, liveProvider, providerStatus } from './providers.ts';
import { rate } from './billing.ts';

const secret = z
  .string()
  .trim()
  .regex(/^[\x21-\x7e]{1,2048}$/);
export const keyChange = z.strictObject({ projectId: id, provider: apiProvider, secret });
export const discover = z.strictObject({
  url: z.url({ protocol: /^https$/ }).max(512),
  token: z.union([secret, z.literal('')]),
});
export const fieldName = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,100}$/)
  .refine((name) => !['constructor', 'prototype'].includes(name));
export const toolChoice = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/),
  fields: z.array(fieldName),
  messagesArray: z.boolean(),
  required: z.array(fieldName),
  fingerprint: z.string().length(64),
});
export type ToolChoice = z.infer<typeof toolChoice>;
export const mcpBinding = discover.extend({
  tool: toolChoice.shape.name,
  field: fieldName,
  fingerprint: toolChoice.shape.fingerprint,
  model: z
    .string()
    .trim()
    .max(128)
    .regex(/^[a-zA-Z0-9_.:/@-]*$/),
  perCall: rate,
});
export const bindMcp = mcpBinding.extend({ projectId: id, confirm: z.literal(true) });
export type McpBinding = z.infer<typeof mcpBinding>;
export const integrationStatus = z.object({
  connections: z.array(
    providerStatus.extend({
      key: liveProvider,
      source: z.enum(['server', 'relay', 'none']),
    }),
  ),
  target: mcpBinding.omit({ token: true, fingerprint: true }).strip().nullable(),
  server: z.object({ resource: z.url(), builtin: z.boolean() }).nullable(),
});
export type IntegrationStatus = z.infer<typeof integrationStatus>;
