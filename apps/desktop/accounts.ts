import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';
import { setTimeout as wait } from 'node:timers/promises';

const issuer = 'https://auth.openai.com';
export const resource = 'https://api.openai.com/v1';
const jwks = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'));
const scope = 'chatgpt.tokens.use.direct';
const token = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  id_token: z.string().min(1).optional(),
  expires_in: z.number().positive(),
  scope: z.string().optional(),
  token_type: z.string().regex(/^bearer$/i),
});
const credentials = z.object({
  access: z.string(),
  refresh: z.string(),
  expires: z.number(),
  scope: z.string(),
});
const registration = z.object({
  client: z.string(),
  subject: z.string(),
  label: z.string(),
  credentials: credentials.optional(),
});
export const profile = z.object({
  toolKey: z.string().default(() => secret()),
  host: z.string().default(() => 'urn:uuid:' + randomUUID()),
  accounts: registration.array().default([]),
  active: z.string().optional(),
  links: z.array(z.object({ url: z.string(), account: z.string(), secret: z.string() })).default([]),
});
export type Profile = z.infer<typeof profile>;
export type Account = z.infer<typeof registration>;
export const secret = () => randomBytes(32).toString('base64url');

export async function identity(
  jwt: string,
  client: string,
  nonce: string,
  verify: JWTVerifyGetKey = jwks,
) {
  const { payload } = await jwtVerify(jwt, verify, {
    issuer,
    audience: client,
    algorithms: ['RS256'],
    requiredClaims: ['sub', 'exp', 'nonce'],
  });
  if (payload.nonce !== nonce || !payload.sub || (payload.azp && payload.azp !== client))
    throw new Error('identity');
  return { subject: payload.sub, label: z.email().safeParse(payload.email).data ?? 'ChatGPT' };
}
async function exchange(form: Record<string, string>, old?: Account['credentials']) {
  const response = await fetch(issuer + '/api/accounts/oauth/token', {
    method: 'POST',
    redirect: 'error',
    body: new URLSearchParams({ ...form, resource }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('login');
  const data = token.parse(await response.json());
  const granted = data.scope ?? old?.scope;
  if (!granted?.split(' ').includes(scope)) throw new Error('plan');
  return {
    jwt: data.id_token,
    auth: credentials.parse({
      access: data.access_token,
      refresh: data.refresh_token ?? old?.refresh,
      expires: Date.now() + 1000 * data.expires_in,
      scope: granted,
    }),
  };
}

// OpenAI's dynamic public-client flow. Only the local browser receives the
// authorization URL. Neither the Relay instance nor MCP servers see tokens.
export async function signIn(host: string, prior?: Account, signal?: AbortSignal) {
  const state = secret(),
    nonce = secret(),
    verifier = secret(),
    start = '/' + secret();
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('loopback');
  const origin = 'http://127.0.0.1:' + address.port;
  const redirect_uri = origin + '/auth/callback';
  const params = new URLSearchParams({
    client_id: prior?.client ?? 'dynamic_agent_client',
    ext_agent_host_id: host,
    response_type: 'code',
    redirect_uri,
    resource,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    scope: 'openid profile email offline_access resource.invoke ' + scope,
  });
  if (!prior) params.set('agent_name_hint', 'Relay Desktop');
  let used = false;
  let reject!: (error: Error) => void;
  let resolve!: (data: { client: string; code: string }) => void;
  const callback = new Promise<{ client: string; code: string }>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const abort = () => reject(new Error('cancelled'));
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => reject(new Error('timeout')), 300000);
  server.on('request', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const invalid = () => res.writeHead(400).end('Ungültiger Aufruf.');
    if (
      used ||
      req.method !== 'GET' ||
      req.headers.host !== new URL(origin).host ||
      !req.url?.startsWith('/')
    )
      return invalid();
    if (req.url === start)
      return res.end(
        '<!doctype html><html lang="de"><title>Relay Desktop</title><h1>Relay Desktop</h1><p>Erlaube die Nutzung deines ChatGPT-Plans für diesen Rechner. Es gelten dein Kontingent und deine Einstellungen für Credits.</p><a href="' +
          start +
          '/login">Continue with ChatGPT</a></html>',
      );
    if (req.url === start + '/login')
      return res
        .writeHead(302, { Location: issuer + '/api/accounts/authorize?' + params.toString() })
        .end();
    if (!req.url.startsWith('/auth/callback?')) return invalid();
    const query = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1));
    if (query.get('state') !== state) return invalid();
    used = true;
    const client = query.get('client_id') ?? prior?.client;
    const code = query.get('code');
    if (
      query.has('error') ||
      !client ||
      client === 'dynamic_agent_client' ||
      (prior && client !== prior.client) ||
      !code
    ) {
      reject(new Error('login'));
      return invalid();
    }
    resolve({ client, code });
    return res.end('Zurück zu Relay Desktop. Prüfe den Anmeldestatus im Terminal.');
  });
  console.log('Öffne diese lokale Adresse auf diesem Rechner, um dich anzumelden: ' + origin + start);
  try {
    const { client, code } = await callback;
    const { jwt, auth } = await exchange({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri,
      client_id: client,
    });
    if (!jwt) throw new Error('login');
    const who = await identity(jwt, client, nonce);
    if (prior && prior.subject !== who.subject) throw new Error('identity');
    return { ...who, client, credentials: auth };
  } finally {
    signal?.removeEventListener('abort', abort);
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

export async function access(account: Account, save: () => Promise<void>) {
  const old = account.credentials;
  if (!old) throw new Error('login');
  if (old.expires <= Date.now() + 90000) {
    const { auth } = await exchange(
      { grant_type: 'refresh_token', client_id: account.client, refresh_token: old.refresh },
      old,
    );
    account.credentials = auth;
    await save();
  }
  return account.credentials!.access;
}
export async function logout(account: Account) {
  const auth = account.credentials;
  if (!auth) return;
  for (let i = 0; i < 3; i++) {
    const response = await fetch(issuer + '/api/accounts/oauth/revoke', {
      method: 'POST',
      redirect: 'error',
      body: new URLSearchParams({
        client_id: account.client,
        token: auth.refresh,
        token_type_hint: 'refresh_token',
      }),
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (response?.status === 200) {
      delete account.credentials;
      return;
    }
    if (response && response.status < 500) break;
    await wait(500 * 2 ** i);
  }
  delete account.credentials;
  console.warn(
    'Widerruf nicht bestätigt. Trenne Relay Desktop zusätzlich in den ChatGPT-Einstellungen.',
  );
}
