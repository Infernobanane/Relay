import { createLocalJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { identity, scopes } from '../../../../../libs/contracts/clients.ts';

export type Principal = { clientId: string; subject: string; expiresAt: number; scopes: string[] };
const publicKey = z
  .object({
    kid: z.string().min(1).max(160),
    kty: z.enum(['RSA', 'EC']),
    use: z.literal('sig').optional(),
    alg: z.enum(['RS256', 'ES256']).optional(),
    n: z.string().optional(),
    e: z.string().optional(),
    crv: z.literal('P-256').optional(),
    x: z.string().optional(),
    y: z.string().optional(),
    d: z.never().optional(),
    k: z.never().optional(),
    p: z.never().optional(),
    q: z.never().optional(),
    key_ops: z.array(z.literal('verify')).optional(),
  })
  .refine((k) => (k.kty === 'RSA' ? !!k.n && !!k.e : !!k.x && !!k.y && !!k.crv));
const claims = z.object({
  client_id: identity,
  sub: identity,
  iat: z.int(),
  exp: z.int(),
  jti: z.string().min(1),
  scope: z.string(),
  aud: z.string(),
});
export function createAuthority(origin: string, issuer: string, encoded: string) {
  if (!issuer && !encoded) return null;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
  if (!URL.canParse(issuer) || issuer.length > 512 || (!origin.startsWith('https://') && !local))
    throw new Error('MCP-Konfiguration prüfen.');
  const url = new URL(issuer);
  if (
    (url.hostname === 'demo.invalid' && !local) ||
    url.protocol !== 'https:' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !encoded
  )
    throw new Error('MCP-Aussteller und öffentliche Schlüssel prüfen.');
  const resource = origin + '/mcp';
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as unknown;
  } catch {
    throw new Error('MCP benötigt einen öffentlichen JWKS.');
  }
  const keys = z.object({ keys: z.array(publicKey).min(1).max(32) }).safeParse(parsed);
  if (!keys.success) throw new Error('MCP benötigt einen öffentlichen JWKS.');
  const resolve = createLocalJWKSet(keys.data);
  return {
    issuer,
    resource,
    async verify(token: string): Promise<Principal> {
      const { payload, protectedHeader } = await jwtVerify(token, resolve, {
        algorithms: ['RS256', 'ES256'],
        issuer,
        audience: resource,
        typ: 'at+jwt',
        maxTokenAge: 3600,
      });
      const c = claims.parse(payload);
      const permissions = c.scope.split(' ');
      if (
        !protectedHeader.kid ||
        c.aud !== resource ||
        c.exp <= c.iat ||
        c.exp - c.iat > 3600 ||
        !scopes.some((s) => permissions.includes(s))
      )
        throw new Error('Invalid MCP token');
      return { clientId: c.client_id, subject: c.sub, expiresAt: c.exp * 1000, scopes: permissions };
    },
  };
}
