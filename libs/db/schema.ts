import type { DesktopTurn, Inventory, StopReason } from '../contracts/desktop.ts';
import type { CallState, Topic } from '../contracts/mcp.ts';
import { sql } from 'drizzle-orm';
import { numeric, jsonb } from 'drizzle-orm/pg-core';
import type { PlanDraft, StepCost, Suggestion, AutomationState } from '../contracts/plans.ts';
import type { GithubPin } from '../contracts/github.ts';
import type { Quote } from '../contracts/billing.ts';
import {
  check,
  type PgTableExtraConfigValue,
  pgTable,
  text,
  timestamp,
  boolean,
  integer,
  uuid,
  pgEnum,
  unique,
  uniqueIndex,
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
  setupOrigin: text(),
  name: text().notNull(),
});
export const projects = pgTable('projects', {
  id: id(),
  name: text().notNull(),
  automationEnabled: boolean().notNull().default(false),
  createdAt: created(),
});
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
// A chat connection represents an external participant. It never grants access
// to an internal agent, private requests, or messages preceding admission.
export const chatLinks = pgTable(
  'mcp_chat_links',
  {
    id: id(),
    ...location(),
    userId: userRef(),
    issuer: text().notNull(),
    resource: text().notNull(),
    clientId: text().notNull(),
    subject: text().notNull(),
    name: text().notNull(),
    after: integer().notNull(),
    dailyLimit: integer().notNull(),
    createdAt: created(),
    expiresAt: instant().notNull(),
    revokedAt: instant(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }),
    unique().on(t.channelId, t.id),
    index().on(t.clientId, t.subject),
    uniqueIndex('mcp_chat_name')
      .on(t.channelId, sql`lower(${t.name})`)
      .where(sql`${t.revokedAt} is null`),
    uniqueIndex('mcp_chat_actor')
      .on(t.channelId, t.issuer, t.clientId, t.subject)
      .where(sql`${t.revokedAt} is null`),
  ],
);

export const desktops = pgTable(
  'desktop_links',
  {
    id: id(),
    ...location(),
    userId: userRef(),
    tokenHash: text().notNull().unique(),
    model: text(),
    inventory: jsonb().$type<Inventory>().notNull(),
    enabled: jsonb().$type<string[]>().notNull().default([]),
    instructions: text().notNull().default(''),
    after: integer().notNull(),
    turn: jsonb().$type<DesktopTurn>(),
    error: text().$type<StopReason>(),
    seenAt: created(),
    revokedAt: instant(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }),
    unique().on(t.channelId, t.id),
    uniqueIndex('active_desktop')
      .on(t.channelId)
      .where(sql`${t.revokedAt} is null`),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: id(),
    ...location(),
    chatLinkId: uuid(),
    desktopId: uuid(),
    desktopModel: text(),
    origin: text({ enum: ['human', 'agent', 'mcp', 'desktop'] })
      .notNull()
      .default('human'),
    userId: text().references(() => user.id, { onDelete: 'cascade' }),
    clientMessageId: uuid(),
    jobId: uuid().unique(),
    position: integer().notNull(),
    body: text().notNull(),
    createdAt: created(),
  },
  (t): PgTableExtraConfigValue[] => [
    check(
      'message_author_check',
      sql`
      (${t.origin}='desktop' and ${t.desktopId} is not null and ${t.desktopModel} is not null and ${t.chatLinkId} is null and ${t.userId} is null and ${t.clientMessageId} is not null and ${t.jobId} is null)
      or (${t.desktopId} is null and ${t.desktopModel} is null and (
      (${t.origin} = 'human' and ${t.chatLinkId} is null and ${t.userId} is not null and ${t.clientMessageId} is not null and ${t.jobId} is null)
      or (${t.origin} = 'mcp' and ${t.chatLinkId} is not null and ${t.userId} is null and ${t.clientMessageId} is not null and ${t.jobId} is null)
      or (${t.origin} = 'agent' and ${t.chatLinkId} is null and ${t.userId} is null and ${t.clientMessageId} is null and ${t.jobId} is not null)))
    `,
    ),
    foreignKey({
      name: 'message_job_channel_fk',
      columns: [t.channelId, t.jobId],
      foreignColumns: [jobs.channelId, jobs.id],
    }),
    foreignKey({
      name: 'message_chat_link_fk',
      columns: [t.channelId, t.chatLinkId],
      foreignColumns: [chatLinks.channelId, chatLinks.id],
    }),
    unique().on(t.chatLinkId, t.clientMessageId),
    foreignKey({
      columns: [t.channelId, t.desktopId],
      foreignColumns: [desktops.channelId, desktops.id],
    }),
    unique().on(t.desktopId, t.clientMessageId),
    index('channel_text_search').using('gin', sql`to_tsvector('german', ${t.body})`),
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

// Encrypted connection settings and short-lived OAuth records. Opaque keys
// use the digest of a random handle, never the handle itself.
export const integrationSecrets = pgTable(
  'integration_secrets',
  {
    key: text().primaryKey(),
    ciphertext: text().notNull(),
    expiresAt: instant(),
  },
  (t) => [index().on(t.expiresAt)],
);

export const providerConnections = pgTable('provider_connections', {
  key: text().primaryKey(),
  enabled: boolean().notNull().default(true),
});
export const projectConnections = pgTable(
  'project_connections',
  {
    projectId: projectRef(),
    connection: text()
      .notNull()
      .references(() => providerConnections.key),
    enabled: boolean().notNull().default(true),
    grantId: uuid().notNull().defaultRandom(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.connection] })],
);

export const agentProfiles = pgTable(
  'agent_profiles',
  {
    id: id(),
    projectId: projectRef(),
    name: text().notNull(),
    version: integer().notNull().default(1),
    createdAt: created(),
  },
  (t) => [unique().on(t.projectId, t.id), unique().on(t.projectId, t.name)],
);

export const agentVersions = pgTable(
  'agent_profile_versions',
  {
    projectId: projectRef(),
    profileId: uuid().notNull(),
    version: integer().notNull(),
    connection: text().notNull(),
    model: text().notNull(),
    name: text().notNull(),
    instructions: text().notNull(),
    active: boolean().notNull(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.profileId, t.version] }),
    foreignKey({
      columns: [t.projectId, t.profileId],
      foreignColumns: [agentProfiles.projectId, agentProfiles.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.projectId, t.connection],
      foreignColumns: [projectConnections.projectId, projectConnections.connection],
    }),
  ],
);

export const agentLeads = pgTable(
  'agent_leads',
  {
    projectId: projectRef().primaryKey(),
    profileId: uuid().notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.profileId],
      foreignColumns: [agentProfiles.projectId, agentProfiles.id],
    }).onDelete('cascade'),
  ],
);

export const taskPlans = pgTable(
  'task_plans',
  {
    id: id(),
    channelId: uuid().notNull(),
    entryId: uuid().notNull(),
    revision: integer().notNull(),
    version: integer().notNull(),
    draft: jsonb().$type<PlanDraft>().notNull(),
    automationState: text().$type<AutomationState>().notNull().default('off'),
    automationId: uuid().unique(),
    automationUserId: text().references(() => user.id),
    automationSessionId: text(),
    costs: jsonb().$type<StepCost[]>().notNull(),
    createdBy: text()
      .notNull()
      .references(() => user.id),
    approvedBy: text().references(() => user.id),
    createdAt: created(),
    approvedAt: instant(),
  },
  (t) => [
    unique().on(t.entryId, t.version),
    foreignKey({
      name: 'plan_entry_fk',
      columns: [t.channelId, t.entryId],
      foreignColumns: [entries.channelId, entries.id],
    }),
    foreignKey({
      name: 'plan_revision_fk',
      columns: [t.entryId, t.revision],
      foreignColumns: [revisions.entryId, revisions.revision],
    }),
  ],
);
export const repositoryBindings = pgTable(
  'repository_bindings',
  {
    id: id(),
    ...location(),
    checkedAt: created(),
    installationId: text().notNull(),
    repositoryId: text().notNull(),
    repository: text().notNull(),
    branch: text().notNull(),
    paths: text().array().notNull(),
    external: boolean().notNull().default(false),
    version: integer().notNull().default(1),
    userId: userRef(),
    ...dates(),
  },
  (t) => [
    foreignKey({
      name: 'binding_channel_fk',
      columns: [t.projectId, t.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }),
    unique().on(t.channelId, t.repositoryId, t.branch),
  ],
);

export const mcpServers = pgTable('mcp_servers', {
  id: id(),
  fingerprint: text().notNull().unique(),
  name: text().notNull(),
  createdAt: created(),
});
export const toolGrants = pgTable(
  'tool_grants',
  {
    id: id(),
    ...location(),
    serverId: uuid()
      .notNull()
      .references(() => mcpServers.id),
    profileId: uuid().notNull(),
    version: integer().notNull(),
    tool: text().notNull(),
    schemaVersion: integer().notNull(),
    external: boolean().notNull().default(false),
    dailyLimit: integer().notNull(),
    timeoutMs: integer().notNull(),
    userId: userRef(),
    createdAt: created(),
    revokedAt: instant(),
  },
  (t) => [
    foreignKey({
      name: 'tool_channel_fk',
      columns: [t.projectId, t.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }),
    foreignKey({
      name: 'tool_profile_fk',
      columns: [t.projectId, t.profileId, t.version],
      foreignColumns: [agentVersions.projectId, agentVersions.profileId, agentVersions.version],
    }),
    unique().on(t.channelId, t.id),
    uniqueIndex('tool_active_profile')
      .on(t.channelId, t.profileId)
      .where(sql`${t.revokedAt} is null`),
  ],
);
export const toolCalls = pgTable(
  'tool_calls',
  {
    id: id(),
    channelId: uuid().notNull(),
    grantId: uuid().notNull(),
    userId: userRef(),
    sessionId: text().notNull(),
    requestId: uuid().notNull(),
    entryId: uuid().notNull(),
    revision: integer().notNull(),
    topic: text().$type<Topic>().notNull(),
    state: text().$type<CallState>().notNull(),
    durationMs: integer(),
    sourceRevision: text(),
    body: text(),
    createdAt: created(),
    expiresAt: instant(),
  },
  (t) => [
    foreignKey({
      name: 'tool_grant_fk',
      columns: [t.channelId, t.grantId],
      foreignColumns: [toolGrants.channelId, toolGrants.id],
    }),
    foreignKey({
      name: 'tool_entry_fk',
      columns: [t.channelId, t.entryId],
      foreignColumns: [entries.channelId, entries.id],
    }),
    unique().on(t.userId, t.requestId),
    index().on(t.channelId, t.createdAt),
    index().on(t.expiresAt),
  ],
);
const planning = () => ({
  mcpCallId: uuid().references(() => toolCalls.id),
  github: jsonb().$type<GithubPin>(),
  propose: boolean().notNull().default(false),
  planId: uuid().references(() => taskPlans.id),
  planKey: text(),
});
// Only references are retained for revalidation, never a copy of the channel text.
export const agentPreviews = pgTable(
  'agent_previews',
  {
    id: id(),
    ...location(),
    userId: userRef(),
    sessionId: text()
      .notNull()
      .references(() => session.id, { onDelete: 'cascade' }),
    entryId: uuid().notNull(),
    revision: integer().notNull(),
    profileId: uuid().notNull(),
    version: integer().notNull(),
    sourceIds: uuid().array().notNull(),
    expiresAt: instant().notNull(),
    quote: jsonb().$type<Quote>(),
    ...planning(),
  },
  (t) => [
    index().on(t.expiresAt),
    foreignKey({
      columns: [t.projectId, t.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }),
    foreignKey({ columns: [t.channelId, t.entryId], foreignColumns: [entries.channelId, entries.id] }),
    foreignKey({
      columns: [t.entryId, t.revision],
      foreignColumns: [revisions.entryId, revisions.revision],
    }),
    foreignKey({
      columns: [t.projectId, t.profileId, t.version],
      foreignColumns: [agentVersions.projectId, agentVersions.profileId, agentVersions.version],
    }),
  ],
);

// A run pins a task revision. Equal inputs from the same person converge on
// one plan, even when two browser tabs created separate previews.
export const runs = pgTable(
  'runs',
  {
    id: id(),
    ...location(),
    entryId: uuid().notNull(),
    revision: integer().notNull(),
    userId: text()
      .notNull()
      .references(() => user.id),
    fingerprint: text().notNull(),
    planVersion: integer().notNull().default(1),
    createdAt: created(),
  },
  (t) => [
    unique().on(t.userId, t.entryId, t.revision, t.fingerprint),
    unique().on(t.projectId, t.channelId, t.id),
    foreignKey({
      name: 'run_channel_fk',
      columns: [t.projectId, t.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }),
    foreignKey({
      name: 'run_entry_fk',
      columns: [t.channelId, t.entryId],
      foreignColumns: [entries.channelId, entries.id],
    }),
    foreignKey({
      name: 'run_revision_fk',
      columns: [t.entryId, t.revision],
      foreignColumns: [revisions.entryId, revisions.revision],
    }),
  ],
);

const runRef = () => ({ ...location(), runId: uuid().notNull() });
export const runSteps = pgTable(
  'run_steps',
  {
    id: id(),
    ...runRef(),
    position: integer().notNull(),
    ...planning(),
    handoffIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    profileId: uuid().notNull(),
    version: integer().notNull(),
    sourceIds: uuid().array().notNull(),
  },
  (t) => [
    index().on(t.planId, t.planKey),
    unique().on(t.runId, t.position),
    unique().on(t.runId, t.id),
    foreignKey({
      name: 'step_run_fk',
      columns: [t.projectId, t.channelId, t.runId],
      foreignColumns: [runs.projectId, runs.channelId, runs.id],
    }),
    foreignKey({
      name: 'step_profile_fk',
      columns: [t.projectId, t.profileId, t.version],
      foreignColumns: [agentVersions.projectId, agentVersions.profileId, agentVersions.version],
    }),
  ],
);
export const stepDependencies = pgTable(
  'step_dependencies',
  {
    runId: uuid().notNull(),
    stepId: uuid().notNull(),
    predecessorId: uuid().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.stepId, t.predecessorId] }),
    foreignKey({
      name: 'dependency_step_fk',
      columns: [t.runId, t.stepId],
      foreignColumns: [runSteps.runId, runSteps.id],
    }),
    foreignKey({
      name: 'dependency_predecessor_fk',
      columns: [t.runId, t.predecessorId],
      foreignColumns: [runSteps.runId, runSteps.id],
    }),
  ],
);

export const jobState = pgEnum('job_state', [
  'queued',
  'claimed',
  'dispatching',
  'stopping',
  'succeeded',
  'cancelled',
  'blocked',
  'failed',
  'uncertain',
]);
export const clientGrants = pgTable(
  'mcp_client_grants',
  {
    id: id(),
    ...location(),
    userId: userRef(),
    issuer: text().notNull(),
    resource: text().notNull(),
    clientId: text().notNull(),
    subject: text().notNull(),
    profileId: uuid().notNull(),
    version: integer().notNull(),
    invoke: boolean().notNull(),
    dailyLimit: integer().notNull(),
    createdAt: created(),
    expiresAt: instant().notNull(),
    revokedAt: instant(),
  },
  (t) => [
    foreignKey({
      name: 'client_channel_fk',
      columns: [t.projectId, t.channelId],
      foreignColumns: [channels.projectId, channels.id],
    }),
    foreignKey({
      name: 'client_profile_fk',
      columns: [t.projectId, t.profileId, t.version],
      foreignColumns: [agentVersions.projectId, agentVersions.profileId, agentVersions.version],
    }),
    unique().on(t.channelId, t.id),
    uniqueIndex('mcp_active_client')
      .on(t.channelId, t.clientId, t.subject, t.profileId)
      .where(sql`${t.revokedAt} is null`),
    index().on(t.clientId, t.subject),
  ],
);
export const clientRequests = pgTable(
  'mcp_requests',
  {
    id: id(),
    channelId: uuid().notNull(),
    clientGrantId: uuid().notNull(),
    requestKey: text().notNull().unique(),
    fingerprint: text().notNull(),
    prompt: text(),
    quote: jsonb().$type<Quote>().notNull(),
    createdAt: created(),
    expiresAt: instant().notNull(),
    deniedAt: instant(),
  },
  (t) => [
    foreignKey({
      name: 'mcp_request_grant_fk',
      columns: [t.channelId, t.clientGrantId],
      foreignColumns: [clientGrants.channelId, clientGrants.id],
    }),
    unique().on(t.channelId, t.id),
    index().on(t.clientGrantId, t.createdAt),
    index().on(t.expiresAt),
  ],
);
export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    ...location(),
    runId: uuid(),
    stepId: uuid(),
    attempt: integer().notNull(),
    automationId: uuid(),
    correction: boolean().notNull().default(false),
    sessionId: text(), // Retained after logout so the worker can detect revocation.
    previewId: uuid(),
    clientRequestId: uuid().unique(),
    publishToChannel: boolean().notNull().default(false),
    state: jobState().notNull().default('queued'),
    leaseId: uuid(),
    leaseUntil: instant(),
    createdAt: created(),
    dispatchedAt: instant(),
    finishedAt: instant(),
    result: text(),
    suggestion: jsonb().$type<Suggestion>(),
    inputCharacters: integer(),
  },
  (t) => [
    check(
      'job_origin',
      sql`(${t.clientRequestId} is null and ${t.runId} is not null and ${t.stepId} is not null and ${t.sessionId} is not null and ${t.previewId} is not null) or
     (${t.clientRequestId} is not null and ${t.runId} is null and ${t.stepId} is null and ${t.sessionId} is null and ${t.previewId} is null and not ${t.publishToChannel})`,
    ),
    foreignKey({
      name: 'job_client_request_fk',
      columns: [t.channelId, t.clientRequestId],
      foreignColumns: [clientRequests.channelId, clientRequests.id],
    }),
    unique().on(t.stepId, t.attempt),
    unique().on(t.channelId, t.id),
    index().on(t.state, t.leaseUntil, t.createdAt),
    index().on(t.channelId, t.createdAt),
    foreignKey({
      name: 'job_run_fk',
      columns: [t.projectId, t.channelId, t.runId],
      foreignColumns: [runs.projectId, runs.channelId, runs.id],
    }),
    foreignKey({
      name: 'job_step_fk',
      columns: [t.runId, t.stepId],
      foreignColumns: [runSteps.runId, runSteps.id],
    }),
  ],
);

export const answerReviews = pgTable(
  'answer_reviews',
  {
    jobId: uuid()
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    quality: integer().notNull(),
    evidence: text().notNull(),
    updatedAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.userId] }),
    check('review_quality', sql`${t.quality} between 1 and 5`),
    check('review_evidence', sql`${t.evidence} in ('supported','partial','unsupported','none')`),
  ],
);

export const releases = pgTable(
  'plan_releases',
  {
    planId: uuid()
      .notNull()
      .references(() => taskPlans.id),
    key: text().notNull(),
    jobId: uuid()
      .notNull()
      .unique()
      .references(() => jobs.id),
    messageId: uuid()
      .notNull()
      .references(() => messages.id),
    approvedBy: text()
      .notNull()
      .references(() => user.id),
    evidenceId: uuid().references(() => messages.id),
    knowledgeId: uuid().references(() => entries.id),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.planId, t.key] })],
);

// Several request keys may refer to a single job. Never reuse a key for a
// different request, including the losing request of a concurrent start.
export const jobRequests = pgTable(
  'job_requests',
  {
    userId: text()
      .notNull()
      .references(() => user.id),
    key: uuid().notNull(),
    fingerprint: text().notNull(),
    jobId: uuid()
      .notNull()
      .references(() => jobs.id),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    createdAt: created(),
    jobId: uuid()
      .notNull()
      .references(() => jobs.id),
    actorId: text().references(() => user.id),
    action: text().notNull(),
    decision: jobState().notNull(),
    reason: text().notNull(),
  },
  (t) => [index().on(t.jobId, t.createdAt)],
);

const money = () => numeric({ precision: 32, scale: 12 });
const ledger = () => text({ enum: ['simulation', 'live'] }).notNull();
export const billingControls = pgTable('billing_controls', {
  book: ledger().primaryKey(),
  paused: boolean().notNull().default(false),
  updatedAt: created(),
});
export const priceVersions = pgTable(
  'price_versions',
  {
    id: id(),
    book: ledger(),
    provider: text().notNull(),
    model: text().notNull(),
    currency: text().notNull().default('USD'),
    source: text().notNull(),
    cachedRate: numeric({ precision: 12, scale: 6 }).notNull().default('0'),
    inputRate: numeric({ precision: 12, scale: 6 }).notNull(),
    outputRate: numeric({ precision: 12, scale: 6 }).notNull(),
    maxOutput: integer().notNull(),
    keyVersion: text().notNull(),
    validFrom: created(),
    validUntil: instant(),
    retiredAt: instant(),
  },
  (t) => [index().on(t.book, t.validFrom)],
);
export const budgetPeriods = pgTable(
  'budget_periods',
  {
    book: ledger(),
    month: text().notNull(),
    scope: text().notNull(),
    limit: money(),
    perCall: money(),
    spent: money().notNull().default('0'),
    reserved: money().notNull().default('0'),
  },
  (t) => [
    primaryKey({ columns: [t.book, t.month, t.scope] }),
    check(
      'nonnegative_budgets',
      sql`${t.spent} >= 0 and ${t.reserved} >= 0 and ${t.limit} >= 0 and ${t.perCall} >= 0`,
    ),
  ],
);
export const reservations = pgTable(
  'budget_reservations',
  {
    jobId: uuid()
      .primaryKey()
      .references(() => jobs.id),
    priceId: uuid()
      .notNull()
      .references(() => priceVersions.id),
    projectId: projectRef(),
    entryId: uuid().references(() => entries.id),
    clientGrantId: uuid().references(() => clientGrants.id),
    book: ledger(),
    month: text().notNull(),
    state: text({ enum: ['held', 'unknown', 'settled', 'released'] }).notNull(),
    maximum: money().notNull(),
    maxInput: integer().notNull(),
    actual: money(),
    grantId: uuid(),
    cachedTokens: integer(),
    inputTokens: integer(),
    outputTokens: integer(),
    providerId: text(),
    createdAt: created(),
  },
  (t) => [
    check('reservation_origin', sql`num_nonnulls(${t.entryId},${t.clientGrantId}) = 1`),
    index().on(t.book, t.month, t.projectId),
    index().on(t.entryId),
  ],
);
export const usageEvents = pgTable(
  'usage_events',
  {
    id: id(),
    jobId: uuid()
      .notNull()
      .references(() => reservations.jobId),
    kind: text().notNull(),
    eventKey: text().notNull(),
    amount: money().notNull(),
    actorId: text().references(() => user.id),
    reason: text(),
    createdAt: created(),
  },
  (t) => [unique().on(t.jobId, t.eventKey)],
);
