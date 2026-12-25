import * as z from 'zod/v4';
import { CompactEncrypt, importJWK } from 'jose';

export const credentialPath = z.enum([
  'setup',
  'account/security',
  'integrations/key',
  'integrations/discover',
  'integrations/mcp',
  'auth/sign-in/email',
  'invitations/preview',
  'invitations/accept',
]);
export type CredentialPath = z.infer<typeof credentialPath>;
export const challenge = z.object({
  nonce: z.uuid(),
  key: z.object({ kty: z.literal('RSA'), e: z.string(), n: z.string() }),
});
export const algorithm = 'RSA-OAEP-256';
export const encryption = 'A256GCM';
export async function sealCredentials(
  ticket: z.infer<typeof challenge>,
  purpose: CredentialPath,
  data: unknown,
) {
  const key = await importJWK(ticket.key, algorithm);
  const payload = new TextEncoder().encode(JSON.stringify({ nonce: ticket.nonce, purpose, data }));
  const encrypted = await new CompactEncrypt(payload)
    .setProtectedHeader({ alg: algorithm, enc: encryption })
    .encrypt(key);
  return { encrypted };
}
