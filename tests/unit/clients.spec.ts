import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { issuer, signingFixture } from '../mcp-fixture.ts';
import { createAuthority } from '../../apps/api/src/mcp/server/auth.ts';

const origin = 'https://relay.example.org',
  resource = origin + '/mcp';
void test('MCP-Server · externer Aussteller benötigt HTTPS und öffentliche Schlüssel', async () => {
  const { jwks } = await signingFixture(resource);
  assert.equal(createAuthority(origin, '', ''), null);
  for (const values of [
    [origin, 'http://issuer.test', jwks],
    [origin, 'https://demo.invalid/test', jwks],
    [origin, '', jwks],
    [origin, issuer, ''],
    ['http://insecure.example', issuer, jwks],
    [origin, issuer, 'invalid'],
  ] as const) {
    const [url, iss, keys] = values;
    assert.throws(() => createAuthority(url, iss, keys));
  }
  const secret = Buffer.from(
    JSON.stringify({ keys: [{ kty: 'oct', kid: 'test', k: 'secret' }] }),
  ).toString('base64');
  assert.throws(() => createAuthority(origin, issuer, secret));
});
void test('MCP-Server · Signatur, Aussteller, Ressource, Zeitfenster und Scopes prüfen', async () => {
  const { jwks, sign } = await signingFixture(resource);
  const auth = createAuthority(origin, issuer, jwks)!;
  const now = Math.floor(Date.now() / 1000);
  const actor = await auth.verify(await sign({ scope: 'agents:read' }));
  assert.deepEqual(actor.scopes, ['agents:read']);
  assert.equal(actor.clientId, 'north');
  for (const fields of [
    { iss: 'https://other.example.org' },
    { aud: origin },
    { aud: [resource, origin] },
    { iat: now + 30 },
    { exp: now - 1 },
    { exp: now + 4000 },
    { nbf: now + 30 },
    { scope: 'messages:write' },
    { sub: '' },
    { client_id: '' },
  ]) {
    await assert.rejects(auth.verify(await sign(fields)));
  }
  await assert.rejects(auth.verify(await sign({}, 'JWT')));
  await assert.rejects(auth.verify(await (await signingFixture(resource)).sign()));
});
