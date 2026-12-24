import { randomUUID } from 'node:crypto';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { generateKeyPair, exportJWK, compactDecrypt } from 'jose';
import { z } from 'zod';
import {
  algorithm,
  encryption,
  challenge,
  credentialPath,
  type CredentialPath,
} from '../../../../libs/contracts/credentials.ts';

// Single-instance, short-lived credentials. Only the public key leaves this process.
const pair = generateKeyPair(algorithm);
const pending = new Map<string, number>();
export async function issueChallenge() {
  const now = Date.now();
  for (const [id, expires] of pending) {
    if (expires > now) break;
    pending.delete(id);
  }
  if (pending.size >= 4096) throw new ServiceUnavailableException();
  const nonce = randomUUID();
  pending.set(nonce, now + 60000);
  return challenge.parse({ nonce, key: await exportJWK((await pair).publicKey) });
}
const envelope = z.strictObject({ encrypted: z.string().min(1).max(12288) });
const payload = z.strictObject({ nonce: z.uuid(), purpose: credentialPath, data: z.unknown() });
export async function openCredentials(body: unknown, purpose: CredentialPath) {
  try {
    const { encrypted } = envelope.parse(body);
    const { plaintext } = await compactDecrypt(encrypted, (await pair).privateKey, {
      keyManagementAlgorithms: [algorithm],
      contentEncryptionAlgorithms: [encryption],
    });
    const result = payload.parse(JSON.parse(new TextDecoder().decode(plaintext)) as unknown);
    const expiry = pending.get(result.nonce);
    pending.delete(result.nonce);
    if (!expiry || expiry <= Date.now() || purpose !== result.purpose) throw new Error();
    return result.data;
  } catch {
    throw new BadRequestException();
  }
}
