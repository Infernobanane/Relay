import { randomUUID } from 'node:crypto';
import { generateKeyPair, exportJWK, SignJWT, type JWTPayload } from 'jose';
import { scopes } from '../libs/contracts/clients.ts';
export const issuer = 'https://auth.example.org';
export async function signingFixture(resource: string) {
  const key = await generateKeyPair('ES256');
  const jwks = Buffer.from(
    JSON.stringify({ keys: [{ ...(await exportJWK(key.publicKey)), kid: 'test' }] }),
  ).toString('base64');
  async function sign(fields: JWTPayload = {}, typ = 'at+jwt') {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      iss: issuer,
      aud: resource,
      scope: scopes.join(' '),
      iat: now,
      exp: now + 1200,
      jti: randomUUID(),
      client_id: 'north',
      sub: 'pat',
      ...fields,
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'test', typ })
      .sign(key.privateKey);
  }
  return { jwks, sign };
}
