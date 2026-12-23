import {
  pgTable,
  text,
  timestamp,
  boolean,
  integer,
  uuid,
  pgEnum,
  unique,
  primaryKey,
  foreignKey,
  serial,
  index,
} from 'drizzle-orm/pg-core';
const created = () => timestamp({ withTimezone: true }).defaultNow().notNull();
const instant = () => timestamp({ withTimezone: true });
const id = () => uuid().primaryKey().defaultRandom();
const dates = () => ({ createdAt: created(), updatedAt: created().$onUpdate(() => new Date()) });

export const user = pgTable('user', {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean().default(false).notNull(),
  image: text(),
  ...dates(),
  owner: boolean().notNull().default(false),
  blocked: boolean().notNull().default(false),
});
const userRef = () =>
  text()
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' });
export const session = pgTable(
  'session',
  {
    id: text().primaryKey(),
    token: text().notNull().unique(),
    userId: userRef(),
    expiresAt: instant().notNull(),
    ipAddress: text(),
    userAgent: text(),
    ...dates(),
  },
  (t) => [index().on(t.userId)],
);
export const account = pgTable(
  'account',
  {
    id: text().primaryKey(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: userRef(),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: instant(),
    refreshTokenExpiresAt: instant(),
    scope: text(),
    password: text(),
    ...dates(),
  },
  (t) => [unique().on(t.providerId, t.accountId)],
);
export const verification = pgTable('verification', {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: instant().notNull(),
  ...dates(),
});
export const instance = pgTable('instance_settings', {
  id: integer().primaryKey().default(1),
  name: text().notNull(),
});
export const projects = pgTable('projects', { id: id(), name: text().notNull(), createdAt: created() });
const projectRef = () =>
  uuid()
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' });
export const role = pgEnum('project_role', ['lead', 'developer', 'guest']);
export const members = pgTable(
  'project_members',
  { projectId: projectRef(), userId: userRef(), role: role().notNull() },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);
export const invitations = pgTable('invitations', {
  id: id(),
  projectId: projectRef(),
  email: text().notNull(),
  role: role().notNull(),
  hash: text().notNull().unique(),
  expiresAt: instant().notNull(),
  revokedAt: instant(),
  acceptedAt: instant(),
  createdAt: created(),
});
export const channels = pgTable(
  'channels',
  {
    id: id(),
    projectId: projectRef(),
    name: text().notNull(),
    private: boolean().notNull().default(false),
    createdAt: created(),
    position: integer().default(0).notNull(),
  },
  (t) => [unique().on(t.projectId, t.name), unique().on(t.projectId, t.id)],
);
const location = () => ({ projectId: projectRef(), channelId: uuid().notNull() });
export const channelMembers = pgTable('channel_members', { ...location(), userId: userRef() }, (t) => [
  primaryKey({ columns: [t.channelId, t.userId] }),
  foreignKey({
    columns: [t.projectId, t.channelId],
    foreignColumns: [channels.projectId, channels.id],
  }).onDelete('cascade'),
  foreignKey({
    columns: [t.projectId, t.userId],
    foreignColumns: [members.projectId, members.userId],
  }).onDelete('cascade'),
]);
export const messages = pgTable(
  'messages',
  {
    id: id(),
    ...location(),
    userId: userRef(),
    clientMessageId: uuid().notNull(),
    position: integer().notNull(),
    body: text().notNull(),
    createdAt: created(),
  },
  (t) => [
    unique().on(t.channelId, t.position),
    unique().on(t.channelId, t.userId, t.clientMessageId),
    unique().on(t.channelId, t.id),
    foreignKey({
      columns: [t.projectId, t.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }),
  ],
);
export const attachments = pgTable(
  'attachments',
  {
    id: id(),
    ...location(),
    userId: userRef(),
    messageId: uuid(),
    name: text().notNull(),
    mime: text().notNull(),
    size: integer().notNull(),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }),
    foreignKey({
      columns: [t.channelId, t.messageId],
      foreignColumns: [messages.channelId, messages.id],
    }),
    index().on(t.messageId),
  ],
);
export const entries = pgTable(
  'entries',
  {
    id: id(),
    ...location(),
    kind: text({ enum: ['task', 'knowledge'] }).notNull(),
    userId: userRef(),
    assigneeId: text().references(() => user.id),
    revision: integer().notNull().default(1),
    done: boolean().notNull().default(false),
    approvedBy: text().references(() => user.id),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }),
    unique().on(t.channelId, t.id),
  ],
);
export const revisions = pgTable(
  'entry_revisions',
  {
    id: serial().primaryKey(),
    channelId: uuid().notNull(),
    entryId: uuid().notNull(),
    messageId: uuid().notNull(),
    revision: integer().notNull(),
    createdAt: created(),
  },
  (t) => [
    unique().on(t.entryId, t.revision),
    foreignKey({ columns: [t.channelId, t.entryId], foreignColumns: [entries.channelId, entries.id] }),
    foreignKey({
      columns: [t.channelId, t.messageId],
      foreignColumns: [messages.channelId, messages.id],
    }),
  ],
);
