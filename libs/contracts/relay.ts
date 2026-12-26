import { desktopFeed, modelId } from './desktop.ts';
import * as z from 'zod/v4';
export const id = z.uuid();
export const role = z.enum(['lead', 'developer', 'guest']);
export type Role = z.infer<typeof role>;
const label = z.string().trim().min(1).max(64);
const email = z.email().max(254).toLowerCase();
const password = z.string().min(12).max(128);
const token = z.string().min(24).max(128);
export const named = z.strictObject({ name: label });
export const setup = named.extend({
  instance: label,
  email,
  password,
  token,
  bindOrigin: z.string().max(512).optional(),
});
const currentPassword = z.string().min(1).max(128);
export const securityChange = z.union([
  z.strictObject({ currentPassword, email }),
  z.strictObject({ currentPassword, newPassword: password }),
]);
export const avatarLimit = 2 * 1024 * 1024;
export const invite = z.strictObject({ email, role });
export const ticket = z.strictObject({ token });
export const accept = ticket.extend({ name: label.optional(), password: password.optional() });
export const changeRole = z.strictObject({ role });
export const newChannel = named.extend({
  private: z.boolean(),
  members: z.array(z.string().max(64)).max(100),
});
export const profile = named.extend({ id: z.string(), email, image: id.nullable(), owner: z.boolean() });
export const project = named.extend({ id, role });
export type Project = z.infer<typeof project>;
export const channel = named.extend({ id, private: z.boolean() });
export type Channel = z.infer<typeof channel>;
export const state = z.object({
  ready: z.boolean(),
  routing: z.object({ url: z.string(), origins: z.array(z.string()), canBind: z.boolean() }),
  user: profile.nullable(),
  instance: z.string().optional(),
  projects: z.array(project),
});
export const preview = invite.extend({
  project: z.string(),
  existing: z.boolean(),
  expiresAt: z.iso.datetime(),
});
export const member = named.extend({
  id: z.string(),
  role,
  image: id.nullable(),
  blocked: z.boolean(),
  owner: z.boolean(),
});
export const team = z.object({
  members: z.array(member),
  invitations: z.array(invite.extend({ id, expiresAt: z.iso.datetime() })),
});
export const sessions = z.array(
  z.object({
    id: z.string(),
    current: z.boolean(),
    device: z.string().nullable(),
    createdAt: z.iso.datetime(),
  }),
);
export const attachment = named.extend({ id, name: z.string(), mime: z.string(), size: z.number() });
export type Attachment = z.infer<typeof attachment>;
export const revision = z.number().int().positive();
export const kind = z.enum(['task', 'knowledge']);
export const draft = z
  .strictObject({
    clientMessageId: id,
    body: z.string().trim().max(10000),
    desktopId: id.optional(),
    files: z.array(id).max(6).default([]),
    kind: kind.optional(),
    entryId: id.optional(),
    revision: revision.optional(),
  })
  .refine(
    (value) =>
      (!value.desktopId || (!value.kind && !value.files.length)) &&
      (!!value.body || value.files.length > 0) &&
      (!value.kind || !!value.body) &&
      !!value.entryId === !!value.revision &&
      (!value.entryId || !!value.kind) &&
      new Set(value.files).size === value.files.length,
  );
const commonMessage = z.object({
  id,
  body: z.string(),
  author: z.string(),
  authorId: z.string().nullable(),
  createdAt: z.iso.datetime(),
  position: revision,
  files: z.array(attachment),
});
export const agentReply = z.strictObject({
  hasTool: z.boolean().optional(),
  githubCount: z.int().positive().optional(),
  stepName: z.string().optional(),
  jobId: id,
  profileId: id,
  version: revision,
  model: z.string(),
  entryId: id,
  revision,
  taskMessageId: id,
  sourceIds: z.array(id),
  inputCharacters: z.int().nonnegative().nullable(),
});
export const message = z.discriminatedUnion('origin', [
  commonMessage.extend({
    origin: z.literal('human'),
    kind: kind.nullable(),
    entryId: id.nullable(),
    revision: revision.nullable(),
    agent: z.null(),
  }),
  commonMessage.extend({
    origin: z.literal('desktop'),
    desktopModel: modelId,
    authorId: z.null(),
    kind: z.null(),
    entryId: z.null(),
    revision: z.null(),
    agent: z.null(),
    files: z.array(attachment).max(0),
  }),
  commonMessage.extend({
    origin: z.literal('mcp'),
    authorId: z.null(),
    kind: z.null(),
    entryId: z.null(),
    revision: z.null(),
    agent: z.null(),
    files: z.array(attachment).max(0),
  }),
  commonMessage.extend({
    origin: z.literal('agent'),
    kind: z.null(),
    entryId: z.null(),
    revision: z.null(),
    agent: agentReply,
  }),
]);
export type Message = z.infer<typeof message>;
export const updateEntry = z.strictObject({
  revision,
  assigneeId: z.string().min(1).max(64).nullable().optional(),
  done: z.boolean().optional(),
  confirm: z.literal(true).optional(),
});
export const entry = z.object({
  id,
  kind,
  revision,
  done: z.boolean(),
  assigneeId: z.string().nullable(),
  approvedBy: z.string().nullable(),
});
export type Entry = z.infer<typeof entry>;
export const chatPeer = z.object({ name: z.string(), expiresAt: z.iso.datetime() });
export const feed = z.object({
  desktop: desktopFeed.nullable().default(null),
  chatPeers: chatPeer.array().default([]),
  messages: z.array(message),
  entries: z.array(entry),
  more: z.boolean(),
});
export const ok = z.object({ ok: z.literal(true) });
