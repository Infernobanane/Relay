import { createHmac } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { projectConnections, providerConnections } from '../../../../libs/db/schema.ts';
import { z } from 'zod';
import { readSecret } from '../identity/secrets.ts';
import { mcpBinding } from '../../../../libs/contracts/integrations.ts';
import { catalog, type ApiProvider, type LiveProvider } from '../../../../libs/contracts/providers.ts';
import type { Transaction } from '../database.ts';
import { env } from '../config.ts';

// Private change detector. No credential or fingerprint crosses the API boundary.
export function serverKey(provider: ApiProvider) {
  return env[catalog[provider].variable];
}
export async function credential(tx: Transaction, provider: ApiProvider) {
  return serverKey(provider) || (await readSecret(tx, 'api:' + provider, z.string())) || '';
}
export function gateway(tx: Transaction) {
  return readSecret(tx, 'provider:mcp', mcpBinding);
}
export async function keyVersion(tx: Transaction, provider: LiveProvider) {
  const key = provider === 'mcp' ? JSON.stringify(await gateway(tx)) : await credential(tx, provider);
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
