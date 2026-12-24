import { createHmac } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { projectConnections, providerConnections } from '../../../../libs/db/schema.ts';
import { openAIConnection } from '../../../../libs/contracts/agents.ts';
import type { Transaction } from '../database.ts';
import { env } from '../config.ts';

// Private change detector. No credential or fingerprint crosses the API boundary.
export function keyVersion() {
  return env.RELAY_OPENAI_API_KEY
    ? createHmac('sha256', env.BETTER_AUTH_SECRET).update(env.RELAY_OPENAI_API_KEY).digest('hex')
    : null;
}

export async function grant(tx: Transaction, projectId: string) {
  const [record] = await tx
    .select({ id: projectConnections.grantId })
    .from(projectConnections)
    .innerJoin(providerConnections, eq(projectConnections.connection, providerConnections.key))
    .where(
      and(
        eq(projectConnections.projectId, projectId),
        eq(projectConnections.connection, openAIConnection.key),
        eq(providerConnections.enabled, true),
        eq(projectConnections.enabled, true),
      ),
    );
  return record?.id;
}
