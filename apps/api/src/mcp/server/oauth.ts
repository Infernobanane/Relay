import { randomBytes, randomUUID } from 'node:crypto';
import { urlencoded, type Express } from 'express';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { OAuthClientInformationFullSchema } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { authorizationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidRequestError,
  InvalidScopeError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { chatLinks, clientGrants } from '../../../../../libs/db/schema.ts';
import { pendingLink, scopes, chatScopes, agentScopes } from '../../../../../libs/contracts/clients.ts';
import { address } from '../../config.ts';
import { db, type Transaction } from '../../database.ts';
import { keep, readSecret } from '../../identity/secrets.ts';
import { digest } from '../../identity/auth.ts';
import type { Grant } from './access.ts';

const clientAuthMethods = ['none', 'client_secret_post', 'client_secret_basic'];
const pending = pendingLink.extend({ challenge: z.string(), state: z.string().optional() });
const issued = pending
  .pick({ clientId: true, subject: true, scopes: true })
  .extend({ grantId: z.uuid(), chat: z.boolean().optional() });
const codeInfo = issued.extend({ redirectUri: z.string(), challenge: z.string() });
const accessInfo = issued.extend({ expiresAt: z.number() });
const secret = () => randomBytes(32).toString('base64url');
const after = (seconds: number) => new Date(Date.now() + seconds * 1000);
const resource = () => address.url + '/mcp';
const key = (kind: string, value: string) => 'oauth:' + kind + ':' + digest(address.url + '|' + value);
function validateTarget(target?: URL) {
  if (target && target.href !== resource()) throw new InvalidRequestError('Invalid resource');
}
function callback(raw: string) {
  if (!URL.canParse(raw) || raw.length > 2048 || /[\\#\s]/.test(raw)) return false;
  const url = new URL(raw);
  return (
    !url.password &&
    !url.username &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  );
}
export async function pendingOAuth(tx: Transaction, ticket: string, consume = false) {
  const item = await readSecret(tx, key('pending', ticket), pending, consume);
  if (!item) throw new NotFoundException();
  return item;
}
export async function completeConsent(
  tx: Transaction,
  ticket: string,
  grant?: Grant | typeof chatLinks.$inferSelect,
) {
  const data = await pendingOAuth(tx, ticket, true);
  const target = new URL(data.redirectUri);
  if (data.state !== undefined) target.searchParams.set('state', data.state);
  if (grant) {
    const chat = !('invoke' in grant);
    const allowed = chat ? chatScopes : grant.invoke ? agentScopes : (['agents:read'] as const);
    if (
      grant.clientId !== data.clientId ||
      grant.subject !== data.subject ||
      allowed.some((s) => !data.scopes.includes(s))
    )
      throw new BadRequestException();
    const code = secret();
    const requested = data.scopes.filter((s) => allowed.some((a) => a === s));
    await keep(
      tx,
      key('code', code),
      { ...codeInfo.parse({ ...data, grantId: grant.id, chat }), scopes: requested },
      after(60),
    );
    target.searchParams.set('code', code);
  } else target.searchParams.set('error', 'access_denied');
  return { redirect: target.href };
}
async function current(tx: Transaction, data: z.infer<typeof issued>) {
  const table = data.chat ? chatLinks : clientGrants;
  const [grant] = await tx.select().from(table).where(eq(table.id, data.grantId));
  if (
    !grant ||
    grant.revokedAt ||
    grant.expiresAt <= new Date() ||
    grant.subject !== data.subject ||
    grant.clientId !== data.clientId ||
    grant.issuer !== address.url ||
    grant.resource !== resource()
  )
    throw new InvalidGrantError('Invalid OAuth request');
  return grant;
}
async function issue(tx: Transaction, request: z.infer<typeof issued>) {
  const data = issued.parse(request);
  const grant = await current(tx, data);
  const expiresAt = Math.min(grant.expiresAt.getTime(), after(3600).getTime());
  const access = secret(),
    refresh = secret();
  await keep(tx, key('access', access), { ...data, expiresAt }, new Date(expiresAt));
  await keep(tx, key('refresh', refresh), data, grant.expiresAt);
  return {
    token_type: 'Bearer',
    access_token: access,
    expires_in: Math.floor((expiresAt - Date.now()) / 1000),
    refresh_token: refresh,
    scope: data.scopes.join(' '),
  };
}
export function verifyBuiltin(token: string) {
  return db.transaction(async (tx) => {
    const data = await readSecret(tx, key('access', token), accessInfo);
    if (!data) throw new InvalidGrantError('Invalid OAuth request');
    await current(tx, data);
    return data;
  });
}

// The SDK authenticates clients, validates redirect URIs and verifies S256
// before exchangeAuthorizationCode. The transaction consumes each code once.
const provider: OAuthServerProvider = {
  clientsStore: {
    async registerClient(input) {
      const client = OAuthClientInformationFullSchema.parse(input);
      if (
        !client.redirect_uris.length ||
        client.redirect_uris.length > 10 ||
        !client.redirect_uris.every(callback) ||
        (client.client_name?.length ?? 0) > 160 ||
        !clientAuthMethods.includes(client.token_endpoint_auth_method ?? 'client_secret_post')
      )
        throw new InvalidClientMetadataError('Invalid OAuth request');
      client.token_endpoint_auth_method ??= 'client_secret_post';
      await keep(db, key('client', client.client_id), client, after(90 * 86400));
      return client;
    },
    getClient(id) {
      return readSecret(db, key('client', id), OAuthClientInformationFullSchema);
    },
  },
  async authorize(client, params, res) {
    validateTarget(params.resource);
    if (
      !callback(params.redirectUri) ||
      !/^[a-zA-Z0-9_-]{43}$/.test(params.codeChallenge) ||
      (params.state?.length ?? 0) > 2048
    )
      throw new InvalidRequestError('Invalid OAuth request');
    const requested = params.scopes?.length ? params.scopes : scopes;
    if (
      (!requested.includes('agents:read') && !chatScopes.every((s) => requested.includes(s))) ||
      requested.some((s) => !scopes.some((v) => v === s))
    )
      throw new InvalidScopeError('Invalid OAuth request');
    const ticket = randomUUID();
    await keep(
      db,
      key('pending', ticket),
      {
        clientId: client.client_id,
        subject: randomUUID(),
        name: client.client_name ?? 'MCP-Client',
        scopes: requested,
        redirectUri: params.redirectUri,
        challenge: params.codeChallenge,
        state: params.state,
      },
      after(600),
    );
    res.redirect(303, address.url + '/settings/mcp-clients?connect=' + ticket);
  },
  async challengeForAuthorizationCode(client, code) {
    const data = await readSecret(db, key('code', code), codeInfo);
    if (!data || data.clientId !== client.client_id)
      throw new InvalidGrantError('Invalid OAuth request');
    return data.challenge;
  },
  async exchangeAuthorizationCode(client, code, _verifier, redirectUri, target) {
    validateTarget(target);
    return db.transaction(async (tx) => {
      const data = await readSecret(tx, key('code', code), codeInfo, true);
      if (!data || data.clientId !== client.client_id || data.redirectUri !== redirectUri)
        throw new InvalidGrantError('Invalid OAuth request');
      return issue(tx, data);
    });
  },
  async exchangeRefreshToken(client, token, requested, target) {
    validateTarget(target);
    return db.transaction(async (tx) => {
      const data = await readSecret(tx, key('refresh', token), issued, true);
      if (!data || data.clientId !== client.client_id)
        throw new InvalidGrantError('Invalid OAuth request');
      if (requested) {
        if (!requested.length || requested.some((s) => !data.scopes.some((v) => s === v)))
          throw new InvalidScopeError('Invalid OAuth request');
        data.scopes = data.scopes.filter((s) => requested.includes(s));
      }
      return issue(tx, data);
    });
  },
  async verifyAccessToken(token) {
    const data = await verifyBuiltin(token);
    return {
      ...data,
      token,
      expiresAt: Math.floor(data.expiresAt / 1000),
      resource: new URL(resource()),
    };
  },
};
export function attachOAuth(app: Express) {
  app.get('/.well-known/oauth-authorization-server' + address.prefix, (_req, res) => {
    res.set('Access-Control-Allow-Origin', '*').json({
      issuer: address.url,
      authorization_endpoint: address.url + '/oauth/authorize',
      registration_endpoint: address.url + '/oauth/register',
      token_endpoint: address.url + '/oauth/token',
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: clientAuthMethods,
      scopes_supported: scopes,
    });
  });
  app.use('/oauth', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.host !== new URL(address.url).host) return res.sendStatus(403);
    return next();
  });
  app.use(
    '/oauth/register',
    clientRegistrationHandler({
      clientsStore: provider.clientsStore,
      clientSecretExpirySeconds: 90 * 86400,
    }),
  );
  app.use('/oauth/authorize', authorizationHandler({ provider }));
  // The SDK validates credentials in the form body. Normalize the HTTP Basic
  // variant for confidential clients, using only the IDs and secrets we issue.
  app.post(
    '/oauth/token',
    urlencoded({ extended: false, inflate: false, limit: '16kb' }),
    (req, res, next) => {
      const auth = req.headers.authorization;
      if (!auth) return next();
      const encoded = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(auth)?.[1];
      const parts =
        encoded &&
        /^([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(Buffer.from(encoded, 'base64').toString('utf8'));
      const form = z.record(z.string(), z.string()).safeParse(req.body);
      if (
        !parts ||
        !form.success ||
        form.data['client_secret'] !== undefined ||
        (form.data['client_id'] !== undefined && form.data['client_id'] !== parts[1])
      )
        return res.status(400).json({ error: 'invalid_client' });
      req.body = { ...form.data, client_id: parts[1], client_secret: parts[2] };
      return next();
    },
  );
  app.use('/oauth/token', tokenHandler({ provider }));
}
