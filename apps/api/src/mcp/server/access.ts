import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  clientGrants as grants,
  clientRequests as requests,
  user,
} from '../../../../../libs/db/schema.ts';
import { agentContext, type AgentProfile } from '../../../../../libs/contracts/agents.ts';
import { channelAccess, one, ensureLead } from '../../access/permissions.ts';
import type { Transaction } from '../../database.ts';
import { profiles } from '../../orchestration/profiles.ts';
import { authority } from './config.ts';
import type { Principal } from './auth.ts';

export type Grant = typeof grants.$inferSelect;
export type ClientRequest = typeof requests.$inferSelect;
export function isCurrent(grant: Pick<Grant, 'issuer' | 'resource' | 'expiresAt' | 'revokedAt'>) {
  return (
    !!authority &&
    grant.issuer === authority.issuer &&
    grant.resource === authority.resource &&
    grant.revokedAt === null &&
    grant.expiresAt.getTime() > Date.now()
  );
}
export async function activeOwner(
  tx: Transaction,
  grant: Pick<Grant, 'issuer' | 'resource' | 'expiresAt' | 'revokedAt' | 'userId' | 'channelId'>,
) {
  if (!isCurrent(grant)) throw new NotFoundException();
  one(
    await tx
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.id, grant.userId), eq(user.owner, true), eq(user.blocked, false))),
  );
  const channel = await channelAccess(grant.userId, grant.channelId, tx);
  ensureLead(channel.role);
  return channel;
}
export async function activeProfile(tx: Transaction, grant: Grant) {
  await activeOwner(tx, grant);
  return one(
    (await profiles(tx, grant.projectId)).filter(
      (p) => p.id === grant.profileId && p.version === grant.version,
    ),
  );
}
export function principalFilter(actor: Principal) {
  if (!authority || actor.expiresAt <= Date.now()) throw new ForbiddenException();
  return and(
    eq(grants.issuer, authority.issuer),
    eq(grants.resource, authority.resource),
    eq(grants.clientId, actor.clientId),
    eq(grants.subject, actor.subject),
    isNull(grants.revokedAt),
    gt(grants.expiresAt, sql`clock_timestamp()`),
  );
}
export function inputFor(
  profile: AgentProfile,
  request: Pick<ClientRequest, 'id' | 'prompt' | 'expiresAt'>,
) {
  if (!request.prompt || request.expiresAt.getTime() <= Date.now()) throw new NotFoundException();
  return agentContext.parse({
    profile,
    entryId: request.id,
    revision: 1,
    task: request.prompt,
    sources: [],
  });
}
// Workers never impersonate a browser session. A pending request is bound to
// its original token lifetime, channel, grant and approved profile version.
export async function clientInput(tx: Transaction, id: string, channelId: string) {
  const { grant, request } = one(
    await tx
      .select({ grant: grants, request: requests })
      .from(requests)
      .innerJoin(grants, eq(grants.id, requests.clientGrantId))
      .where(
        and(
          eq(requests.id, id),
          eq(requests.channelId, channelId),
          isNull(requests.deniedAt),
          eq(grants.invoke, true),
        ),
      )
      .for('share', { of: grants }),
  );
  return inputFor(await activeProfile(tx, grant), request);
}
