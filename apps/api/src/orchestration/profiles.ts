import { and, eq, sql } from 'drizzle-orm';
import {
  agentProfiles,
  agentVersions,
  agentLeads,
  projectConnections,
  providerConnections,
} from '../../../../libs/db/schema.ts';
import { agentProfile, testConnection } from '../../../../libs/contracts/agents.ts';
import { type Transaction } from '../database.ts';

export async function profiles(tx: Transaction, projectId: string, includeInactive = false) {
  const rows = await tx
    .select({
      key: agentVersions.connection,
      model: agentVersions.model,
      id: agentProfiles.id,
      version: agentVersions.version,
      name: agentVersions.name,
      instructions: agentVersions.instructions,
      active: agentVersions.active,
      lead: sql<boolean>`coalesce(${agentLeads.profileId} = ${agentProfiles.id}, false)`,
    })
    .from(agentProfiles)
    .innerJoin(
      agentVersions,
      and(
        eq(agentVersions.profileId, agentProfiles.id),
        eq(agentVersions.version, agentProfiles.version),
      ),
    )
    .innerJoin(
      projectConnections,
      and(
        eq(projectConnections.projectId, agentVersions.projectId),
        eq(projectConnections.connection, agentVersions.connection),
      ),
    )
    .innerJoin(providerConnections, eq(providerConnections.key, projectConnections.connection))
    .leftJoin(agentLeads, eq(agentLeads.projectId, agentProfiles.projectId))
    .where(
      and(
        eq(agentProfiles.projectId, projectId),
        includeInactive ? undefined : eq(providerConnections.enabled, true),
        includeInactive ? undefined : eq(projectConnections.enabled, true),
        includeInactive ? undefined : eq(agentVersions.active, true),
      ),
    )
    .orderBy(agentProfiles.createdAt);
  return rows.map(({ key, model, ...row }) =>
    agentProfile.parse({
      ...row,
      connection: { key, model, capabilities: testConnection.capabilities },
    }),
  );
}
