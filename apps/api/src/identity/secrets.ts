import { hkdfSync } from 'node:crypto';
import { CompactEncrypt, compactDecrypt } from 'jose';
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { integrationSecrets as secrets } from '../../../../libs/db/schema.ts';
import type { db, Transaction } from '../database.ts';
import { env } from '../config.ts';

const encryptionKey = new Uint8Array(
  hkdfSync('sha256', env.BETTER_AUTH_SECRET, 'relay', 'integrations-v1', 32),
);
type Store = Transaction | typeof db;

export async function keep(store: Store, key: string, value: unknown, expiresAt: Date | null = null) {
  const ciphertext = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(value)))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', kid: key })
    .encrypt(encryptionKey);
  await store
    .insert(secrets)
    .values({ key, ciphertext, expiresAt })
    .onConflictDoUpdate({ target: secrets.key, set: { ciphertext, expiresAt } });
}

export async function readSecret<T>(store: Store, key: string, schema: z.ZodType<T>, consume = false) {
  const where = and(
    eq(secrets.key, key),
    or(isNull(secrets.expiresAt), gt(secrets.expiresAt, sql`clock_timestamp()`)),
  );
  const [record] = consume
    ? await store.delete(secrets).where(where).returning()
    : await store.select().from(secrets).where(where);
  if (!record) return;
  const { plaintext, protectedHeader } = await compactDecrypt(record.ciphertext, encryptionKey, {
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
  });
  if (protectedHeader.kid !== key) throw new Error('Ungültiger Konfigurationseintrag.');
  return schema.parse(JSON.parse(new TextDecoder().decode(plaintext)) as unknown);
}
export async function forget(store: Store, key: string) {
  await store.delete(secrets).where(eq(secrets.key, key));
}
