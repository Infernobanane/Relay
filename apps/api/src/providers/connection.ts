import { createHmac } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { projectConnections, providerConnections } from '../../../../libs/db/schema.ts';
import { catalog, type LiveProvider } from '../../../../libs/contracts/providers.ts';
import type { Transaction } from '../database.ts';
import { env } from '../config.ts';

// Private change detector. No credential or fingerprint crosses the API boundary.
export function credential(provider: LiveProvider) {
  return env[catalog[provider].variable];
}
export function keyVersion(provider: LiveProvider) {
  const key = credential(provider);
  return key ? createHmac('sha256', env.BETTER_AUTH_SECRET).update(key).digest('hex') : null;
}

export async function grant(tx: Transaction, projectId: string, provider: LiveProvider) {
  const [record] = await tx
    .select({ id: projectConnections.grantId })
    .from(projectConnections)
    .innerJoin(providerConnections, eq(projectConnections.connection, providerConnections.key))
    .where(
      and(
        eq(projectConnections.projectId, projectId),
        eq(projectConnections.connection, provider),
        eq(providerConnections.enabled, true),
        eq(projectConnections.enabled, true),
      ),
    );
  return record?.id;
}
