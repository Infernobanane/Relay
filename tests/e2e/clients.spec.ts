import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { clientsStatus } from '../../libs/contracts/clients.ts';
import { agentProfile } from '../../libs/contracts/agents.ts';
import { channel, project, feed } from '../../libs/contracts/relay.ts';
import { usage } from '../../libs/contracts/billing.ts';
import { issuer, signingFixture } from '../mcp-fixture.ts';
import { Instance, origin, payload } from './instance.ts';

let instance: Instance;
const sdk: Client[] = [];
const resource = origin + '/mcp',
  api = origin + '/api/v1/',
  headers = { Origin: origin };
test.afterEach(async () => {
  for (const client of sdk.splice(0)) await client.close();
  await instance.dispose();
});
async function connect(token: string) {
  const client = new Client({ name: 'relay-test', version: '1' });
  sdk.push(client);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }),
  );
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args });
  const agents = async () =>
    z
      .object({
        agents: z.array(z.object({ name: z.string(), agentId: z.uuid(), canInvoke: z.boolean() })),
      })
      .parse((await call('list_agents')).structuredContent).agents;
  const ask = (agentId: string, requestId: string, text = 'Ein privater Auftrag.') =>
    call('ask_agent', { agentId, requestId, text });
  const result = async (requestId: string) =>
    (await call('get_result', { requestId })).structuredContent;
  return { client, call, agents, ask, result };
}
async function setup(page: Page, workers: number, builtin = false) {
  const { jwks, sign } = await signingFixture(resource);
  instance = new Instance();
  if (!builtin) {
    instance.mcpIssuer = issuer;
    instance.mcpKeys = jwks;
  }
  instance.mockOpenAI = 'mock-openai-only';
  await instance.start(workers);
  const web = page.request;
  const post = async (path: string, data: object) =>
    web.post(api + path, { data: await payload(web, path, data), headers });
  const patch = (path: string, data: object) => web.patch(api + path, { data, headers });
  const credentials = { email: 'mira@example.org', password: randomUUID() };
  expect(
    (
      await post('setup', {
        ...credentials,
        name: 'Mira',
        instance: 'Studio Nord',
        token: instance.code,
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await web.post(origin + '/api/auth/sign-in/email', {
        data: await payload(web, 'auth/sign-in/email', credentials),
        headers,
      })
    ).ok(),
  ).toBe(true);
  async function room(name: string) {
    const p = project.parse(await (await post('projects', { name })).json());
    const base = 'projects/' + p.id;
    const [main] = channel.array().parse(await (await web.get(api + base + '/channels')).json());
    const chat = 'channels/' + main!.id,
      path = chat + '/mcp-clients';
    const read = async () => clientsStatus.parse(await (await web.get(api + path)).json());
    const profile = async (name: string, provider = 'simulation') =>
      agentProfile.parse(
        await (
          await post(base + '/agents', {
            name,
            instructions: 'Prüfe die Anforderungen.',
            lead: provider === 'simulation',
            provider,
          })
        ).json(),
      );
    const share = async (profileId: string, extra: object = {}) =>
      post(path, {
        issuer,
        resource,
        profileId,
        version: 1,
        clientId: 'north',
        subject: 'pat',
        invoke: true,
        confirm: true,
        dailyLimit: 3,
        budget: '0',
        perCall: '0',
        ...extra,
      });
    const revoke = (id: string) => patch(path + '/' + id, { revoke: true });
    const ledger = async (book = 'simulation') =>
      usage.parse(
        await (await web.get(api + base + '/usage?book=' + book + '&channelId=' + main!.id)).json(),
      );
    return { base, chat, path, read, profile, share, revoke, ledger };
  }
  return { web, post, patch, sign, room, credentials };
}
test('MCP-Server · Authentifizierung, getrennte Projekte und private Ergebnisse', async ({
  page,
  request,
}, info) => {
  const { web, room, sign } = await setup(page, 2);
  const a = await room('Roblox');
  await a.profile('Atlas');
  const first = await request.get(resource);
  expect(first.status()).toBe(401);
  const metadata = origin + '/.well-known/oauth-protected-resource/mcp';
  expect(first.headers()['www-authenticate']).toContain(metadata);
  expect(await (await request.get(metadata)).json()).toMatchObject({
    resource,
    authorization_servers: [issuer],
  });
  const bearer = { Authorization: 'Bearer ' + (await sign()) };
  expect((await web.get(resource, { headers: bearer })).status()).toBe(403);
  expect(
    (
      await request.get(resource, { headers: { ...bearer, Origin: 'https://other.example.org' } })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.get(resource, {
        headers: { Authorization: 'Bearer ' + (await sign({ aud: origin })) },
      })
    ).status(),
  ).toBe(401);
  expect((await request.get(resource, { headers: bearer })).status()).toBe(405);
  const north = await connect(await sign());
  expect(await north.agents()).toEqual([]);
  await page.setViewportSize({ width: 1400, height: 1090 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('link', { name: 'MCP-Clients' }).click();
  const save = page.getByRole('button', { name: 'Client freigeben' });
  await expect(save).toBeDisabled();
  await page.getByLabel('Client-ID').fill('north');
  await page.getByLabel('Subjekt').fill('pat');
  await page.getByRole('checkbox', { name: /Aufträge stellen/ }).check();
  await page.getByRole('checkbox', { name: /Ich bestätige/ }).check();
  await page.screenshot({ path: info.outputPath('clients.png') });
  await save.click();
  await expect(page.getByText('Aufträge erlaubt', { exact: true })).toBeVisible();
  const audit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.locator('relay-client-settings').evaluate((el) => el.clientWidth >= el.scrollWidth),
    ).toBe(true);
  }
  await page.screenshot({ path: info.outputPath('clients-mobile.png') });
  const b = await room('Privat');
  const iris = await b.profile('Iris');
  expect((await b.share(iris.id, { clientId: 'south' })).ok()).toBe(true);
  const south = await connect(await sign({ client_id: 'south' }));
  const other = await connect(await sign({ sub: 'other' }));
  expect(await other.agents()).toEqual([]);
  const [atlas] = await north.agents(),
    [allowed] = await south.agents();
  expect((await north.agents()).map((a) => a.name)).toEqual(['Atlas']);
  expect((await south.agents()).map((a) => a.name)).toEqual(['Iris']);
  const reader = await connect(await sign({ scope: 'agents:read' }));
  expect((await reader.client.listTools()).tools.map((t) => t.name)).toEqual(['list_agents']);
  const id = randomUUID(),
    agentId = atlas!.agentId;
  const message = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'ask_agent', arguments: { agentId, requestId: id, text: 'Test' } },
  };
  const insufficient = await request.post(resource, {
    headers: { Authorization: 'Bearer ' + (await sign({ scope: 'agents:read' })) },
    data: message,
  });
  expect(insufficient.status()).toBe(403);
  expect(insufficient.headers()['www-authenticate']).toContain('agents:invoke');
  expect((await request.post(resource, { headers: bearer, data: [message, message] })).status()).toBe(
    400,
  );
  expect(
    (
      await request.post(resource, { headers: bearer, data: { ...message, extra: 'a'.repeat(32768) } })
    ).status(),
  ).toBe(413);
  expect((await south.ask(agentId, id)).isError).toBe(true);
  expect((await north.ask(allowed!.agentId, id)).isError).toBe(true);
  expect(
    (
      await north.call('ask_agent', {
        agentId,
        requestId: id,
        text: 'Privat',
        sourceIds: [randomUUID()],
      })
    ).isError,
  ).toBe(true);
  const responses = await Promise.all([north.ask(agentId, id), north.ask(agentId, id)]);
  expect(responses.map((r) => r.structuredContent)).toEqual([
    { requestId: id, accepted: true },
    { requestId: id, accepted: true },
  ]);
  expect((await north.ask(agentId, id, 'Geänderter Auftrag')).isError).toBe(true);
  expect((await south.call('get_result', { requestId: id })).isError).toBe(true);
  expect((await other.call('get_result', { requestId: id })).isError).toBe(true);
  await expect
    .poll(() => north.result(id), { timeout: 15000 })
    .toMatchObject({ state: 'succeeded', text: expect.stringContaining('Testantwort von Atlas') });
  expect((await a.ledger()).calls).toHaveLength(1);
  expect((await a.read()).grants[0]?.used).toBe(1);
  expect(await (await web.get(api + a.chat + '/runs')).json()).toEqual([]);
  expect(feed.parse(await (await web.get(api + a.chat + '/messages')).json()).entries).toEqual([]);
  expect(JSON.stringify(await a.read())).not.toContain('Ein privater Auftrag');
  await page.setViewportSize({ width: 1400, height: 1090 });
  await page.getByRole('button', { name: 'Clientzugriff widerrufen' }).click();
  await page.getByRole('button', { name: 'Widerruf bestätigen' }).click();
  await expect(page.getByText('Aufträge erlaubt', { exact: true })).toHaveCount(0);
  expect(await north.agents()).toEqual([]);
  expect((await north.call('get_result', { requestId: id })).isError).toBe(true);
  expect((await north.ask(agentId, randomUUID())).isError).toBe(true);
  // A change of profile version invalidates the grant before another lookup.
  expect(
    (
      await web.patch(api + b.base + '/agents/' + iris.id, {
        headers,
        data: { version: 1, active: true, name: iris.name, lead: true, instructions: 'Neue Version.' },
      })
    ).ok(),
  ).toBe(true);
  expect(await south.agents()).toEqual([]);
  expect((await south.ask(allowed!.agentId, randomUUID())).isError).toBe(true);
});
test('MCP-Server · Leserechte, Warteschlange und persönliche Freigabe mit Budget', async ({
  page,
}, info) => {
  const { room, sign, web, patch, post } = await setup(page, 0);
  const a = await room('Roblox');
  const atlas = await a.profile('Atlas');
  const north = await connect(await sign());
  expect((await a.share(atlas.id, { invoke: false })).ok()).toBe(true);
  const [readonly] = await north.agents();
  expect(readonly?.canInvoke).toBe(false);
  expect((await north.ask(readonly!.agentId, randomUUID())).isError).toBe(true);
  expect((await a.revoke(readonly!.agentId)).ok()).toBe(true);
  expect((await a.share(atlas.id, { dailyLimit: 1 })).ok()).toBe(true);
  const id = (await north.agents())[0]!.agentId,
    requestId = randomUUID();
  expect((await north.ask(id, requestId)).structuredContent).toMatchObject({ accepted: true });
  expect((await north.ask(id, randomUUID())).content).toEqual([{ type: 'text', text: 'DAILY_LIMIT' }]);
  expect(await north.result(requestId)).toMatchObject({ state: 'queued' });
  expect((await a.revoke(id)).ok()).toBe(true);
  expect((await a.ledger()).calls[0]?.state).toBe('released');
  expect((await north.call('get_result', { requestId })).isError).toBe(true);
  const prices = {
    validUntil: new Date(Date.now() + 86400000).toISOString(),
    inputRate: '2',
    cachedRate: '1',
    outputRate: '8',
  };
  expect((await patch('billing/providers/openai', prices)).ok()).toBe(true);
  expect((await patch(a.base + '/providers/openai', { enabled: true })).ok()).toBe(true);
  const live = await a.profile('Nova', 'openai');
  expect((await a.share(live.id)).ok()).toBe(true);
  const disabled = (await north.agents())[0]!.agentId;
  expect((await north.ask(disabled, randomUUID())).content).toEqual([
    { type: 'text', text: 'BUDGET_OR_PRICE' },
  ]);
  expect((await a.revoke(disabled)).ok()).toBe(true);
  expect((await a.share(live.id, { budget: '0.01', perCall: '0.01' })).ok()).toBe(true);
  const agent = (await north.agents())[0]!.agentId;
  const text = 'Entwirf das Inventar mit 30 Plätzen.';
  const ask = async () => {
    const key = randomUUID();
    expect((await north.ask(agent, key, text)).structuredContent).toMatchObject({ accepted: true });
    return key;
  };
  const denied = await ask();
  expect(await north.result(denied)).toMatchObject({ state: 'awaiting_approval' });
  expect((await a.ledger('live')).calls).toHaveLength(0);
  const [draft] = (await a.read()).pending;
  const decide = a.path + '/requests/' + draft!.id;
  const details = {
    action: 'approve',
    confirm: true,
    confirmProvider: 'openai',
    maximum: draft!.maximum,
    priceId: draft!.priceId,
  };
  expect((await post(decide, { ...details, confirmProvider: 'gemini' })).status()).toBe(409);
  expect((await post(decide, details)).status()).toBe(422);
  expect((await post(decide, { action: 'deny' })).ok()).toBe(true);
  expect(await north.result(denied)).toMatchObject({ state: 'denied' });
  expect((await post(decide, details)).status()).toBe(404);
  for (const scope of ['instance', 'project']) {
    expect(
      (
        await patch(a.base + '/budgets', {
          scope,
          book: 'live',
          month: new Date().toISOString().slice(0, 7),
          limit: '1',
          perCall: '0.03',
        })
      ).ok(),
    ).toBe(true);
  }
  const job = await ask();
  await page.setViewportSize({ width: 1360, height: 1110 });
  await page.goto('/settings/mcp-clients');
  const send = page.getByRole('button', { name: 'An OpenAI senden' });
  await expect(send).toBeVisible();
  await expect(page.getByText(text, { exact: true })).toBeVisible();
  await expect(page.getByText('Prüfe die Anforderungen.', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('clients-approve.png') });
  await send.click();
  await expect(send).toHaveCount(0);
  expect(await north.result(job)).toMatchObject({ state: 'queued' });
  expect((await a.ledger('live')).calls).toHaveLength(1);
  expect((await north.ask(agent, randomUUID(), text)).content).toEqual([
    { type: 'text', text: 'BUDGET_OR_PRICE' },
  ]);
  expect((await north.ask(agent, job, text)).structuredContent).toMatchObject({ accepted: true });
  await instance.restart(2);
  await expect
    .poll(() => north.result(job), { timeout: 15000 })
    .toMatchObject({ state: 'succeeded', text: 'Fasse gleiche Gegenstände in einem Platz zusammen.' });
  const ledger = await a.ledger('live');
  expect(ledger.calls).toHaveLength(1);
  expect(ledger.calls[0]?.state).toBe('settled');
  expect((await a.read()).grants[0]?.balance?.spent).toEqual(ledger.calls[0]?.actual);
  instance.mcpIssuer = '';
  instance.mcpKeys = '';
  await instance.restart(0);
  expect((await web.get(resource)).status()).toBe(403);
  expect((await web.get(origin + '/.well-known/oauth-protected-resource/mcp')).status()).toBe(200);
  expect((await a.read()).grants[0]?.active).toBe(false);
  expect(await (await web.get(api + a.chat + '/runs')).json()).toEqual([]);
});

test('Integriertes OAuth · Registrierung, Einwilligung, PKCE, Rotation und Widerruf', async ({
  page,
  request,
}, info) => {
  const { room, credentials } = await setup(page, 0, true);
  const a = await room('Studio');
  await a.profile('Atlas');
  expect((await request.get(resource)).status()).toBe(401);
  expect(
    await (await request.get(origin + '/.well-known/oauth-protected-resource/mcp')).json(),
  ).toMatchObject({ authorization_servers: [origin], resource });
  expect(
    await (await request.get(origin + '/.well-known/oauth-authorization-server')).json(),
  ).toMatchObject({ issuer: origin, code_challenge_methods_supported: ['S256'] });
  const callback = 'http://127.0.0.1:53121/callback';
  const register = (url: string) =>
    request.post(origin + '/oauth/register', {
      data: {
        redirect_uris: [url],
        client_name: 'Lokaler MCP-Test',
        token_endpoint_auth_method: 'none',
      },
    });
  expect((await register('http://external.example.org/return')).status()).toBe(400);
  const confidential = await request.post(origin + '/oauth/register', {
    data: { redirect_uris: [callback], token_endpoint_auth_method: 'client_secret_basic' },
  });
  const registered = z
    .object({ client_id: z.uuid(), client_secret: z.string() })
    .parse(await confidential.json());
  const credentialsHeader = Buffer.from(registered.client_id + ':' + registered.client_secret).toString(
    'base64',
  );
  const badGrant = await request.post(origin + '/oauth/token', {
    headers: { Authorization: 'Basic ' + credentialsHeader },
    form: {
      grant_type: 'authorization_code',
      code: 'invalid',
      code_verifier: 'x'.repeat(43),
      redirect_uri: callback,
    },
  });
  expect(await badGrant.json()).toMatchObject({ error: 'invalid_grant' });
  const details = await register(callback);
  expect(details.status()).toBe(201);
  const { client_id } = z.object({ client_id: z.uuid() }).parse(await details.json());
  const verifier = randomBytes(32).toString('base64url');
  const params = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri: callback,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource,
    state: 'initial',
  });
  const start = origin + '/oauth/authorize?' + params.toString();
  await page.route(callback + '**', (route) => route.fulfill({ contentType: 'text/plain', body: 'OK' }));
  await page.context().clearCookies();
  await page.goto(start);
  await page.getByLabel('E-Mail-Adresse').fill(credentials.email);
  await page.locator('input[type="password"]').fill(credentials.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByText('Verbindungsanfrage von Lokaler MCP-Test')).toBeVisible();
  expect((await a.read()).grants).toHaveLength(0);
  await page.getByRole('button', { name: 'Agenten privat anfragen' }).click();
  await page.getByText('Aufträge stellen und eigene Ergebnisse abrufen').click();
  await page.getByText(/Ich bestätige diesen Zugriff/).click();
  await page.screenshot({ path: info.outputPath('oauth.png') });
  await page.getByRole('button', { name: 'Client freigeben' }).click();
  await page.waitForURL(callback + '**');
  const response = new URL(page.url()).searchParams;
  expect(response.get('state')).toBe('initial');
  const code = z.string().parse(response.get('code'));
  const exchange = (code_verifier: string) =>
    request.post(origin + '/oauth/token', {
      form: {
        client_id,
        code,
        redirect_uri: callback,
        grant_type: 'authorization_code',
        code_verifier,
        resource,
      },
    });
  expect((await exchange('x'.repeat(43))).status()).toBe(400);
  const schema = z.object({ access_token: z.string(), refresh_token: z.string() });
  const pair = schema.parse(await (await exchange(verifier)).json());
  expect((await exchange(verifier)).status()).toBe(400);
  const client = await connect(pair.access_token);
  expect((await client.client.listTools()).tools.map((t) => t.name)).toEqual([
    'list_agents',
    'ask_agent',
    'get_result',
  ]);
  expect(await client.agents()).toMatchObject([{ name: 'Atlas', canInvoke: true }]);
  const refresh = (refresh_token: string) =>
    request.post(origin + '/oauth/token', {
      form: { client_id, grant_type: 'refresh_token', refresh_token, resource },
    });
  const rotated = schema.parse(await (await refresh(pair.refresh_token)).json());
  expect((await refresh(pair.refresh_token)).status()).toBe(400);
  const grant = (await a.read()).grants[0]!;
  expect((await a.revoke(grant.id)).ok()).toBe(true);
  expect(
    (
      await request.get(resource, { headers: { Authorization: 'Bearer ' + rotated.access_token } })
    ).status(),
  ).toBe(401);
  expect((await refresh(rotated.refresh_token)).status()).toBe(400);
});

test('KI-Teilnehmer · drei MCP-Clients lesen und schreiben im selben Kanal ohne Agentenprofil', async ({
  page,
  request,
}, info) => {
  const { web, room, post } = await setup(page, 0, true);
  const a = await room('Studio');
  const message = (body: string, kind?: string) =>
    post(a.chat + '/messages', { clientMessageId: randomUUID(), body, kind });
  expect((await message('Vor der Freigabe')).ok()).toBe(true);
  const callback = 'http://127.0.0.1:53122/return';
  await page.route(callback + '**', (route) => route.fulfill({ contentType: 'text/plain', body: 'OK' }));
  async function join(name: string, limit = 20) {
    const registration = await request.post(origin + '/oauth/register', {
      data: { redirect_uris: [callback], client_name: name, token_endpoint_auth_method: 'none' },
    });
    const { client_id } = z.object({ client_id: z.uuid() }).parse(await registration.json());
    const verifier = randomBytes(32).toString('base64url');
    const params = new URLSearchParams({
      response_type: 'code',
      client_id,
      redirect_uri: callback,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource,
    });
    if (name !== 'ChatGPT') params.set('scope', 'chat:read chat:write');
    await page.goto(origin + '/oauth/authorize?' + params.toString());
    await expect(page.getByLabel('Name im Chat')).toHaveValue(name);
    await page.getByLabel('Nachrichten pro Tag').fill(String(limit));
    await page.getByText(/Ich bestätige diesen Zugriff/).click();
    if (name === 'ChatGPT') await page.screenshot({ path: info.outputPath('chat-consent.png') });
    await page.getByRole('button', { name: 'Chat freigeben' }).click();
    await page.waitForURL(callback + '**');
    const code = z.string().parse(new URL(page.url()).searchParams.get('code'));
    const token = await request.post(origin + '/oauth/token', {
      form: {
        client_id,
        code,
        redirect_uri: callback,
        grant_type: 'authorization_code',
        code_verifier: verifier,
        resource,
      },
    });
    const { access_token } = z
      .object({ access_token: z.string(), scope: z.literal('chat:read chat:write') })
      .parse(await token.json());
    const client = await connect(access_token);
    expect((await client.client.listTools()).tools.map((t) => t.name)).toEqual([
      'list_chats',
      'read_chat',
      'send_chat_message',
    ]);
    const { chats } = z
      .object({ chats: z.array(z.object({ chatId: z.uuid(), as: z.string() })) })
      .parse((await client.call('list_chats')).structuredContent);
    expect(chats.map((c) => c.as)).toEqual([name]);
    const chatId = chats[0]!.chatId;
    const read = async (after = 0) =>
      z
        .object({
          messages: z.array(
            z.strictObject({
              author: z.string(),
              text: z.string(),
              origin: z.string(),
              position: z.number(),
              createdAt: z.string(),
            }),
          ),
          after: z.number(),
          more: z.boolean(),
        })
        .parse((await client.call('read_chat', { chatId, after })).structuredContent);
    const send = (text: string, requestId = randomUUID()) =>
      client.call('send_chat_message', { chatId, text, requestId });
    return { read, send, chatId, client, access_token };
  }
  const gpt = await join('ChatGPT', 1);
  expect((await gpt.read()).messages).toEqual([]);
  await message('Nur für die erste KI sichtbar');
  const claude = await join('Claude');
  const gemini = await join('Gemini');
  expect((await claude.read()).messages).toEqual([]);
  expect((await gpt.client.call('read_chat', { chatId: claude.chatId })).isError).toBe(true);
  expect(
    (
      await claude.client.call('send_chat_message', {
        chatId: gpt.chatId,
        requestId: randomUUID(),
        text: 'Andere Identität',
      })
    ).isError,
  ).toBe(true);
  await message('Interner Auftrag', 'task');
  await message('Wissensentwurf', 'knowledge');
  await page.setViewportSize({ width: 1320, height: 950 });
  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: 'ChatGPT · Claude · Gemini' })).toBeVisible();
  const question = 'Wie teilen wir die Aufgaben für unser Inventar auf?';
  await page.getByRole('textbox', { name: 'Beitrag', exact: true }).fill(question);
  await page.getByRole('button', { name: 'Senden', exact: true }).click();
  await expect(page.getByText(question, { exact: true })).toBeVisible();
  expect((await gpt.read()).messages.map((m) => m.text)).toEqual([
    'Nur für die erste KI sichtbar',
    question,
  ]);
  const first = 'Ich entwerfe die Datenstruktur. @Claude, wie würdest du speichern?';
  const id = randomUUID();
  const sent = await gpt.send(first, id);
  expect(sent.structuredContent).toMatchObject({ posted: true });
  expect((await gpt.send(first, id)).structuredContent).toEqual(sent.structuredContent);
  expect((await gpt.send('Anderer Text', id)).isError).toBe(true);
  expect((await gpt.send('Zu viel')).content).toEqual([{ type: 'text', text: 'DAILY_LIMIT' }]);
  const reply = await claude.read();
  expect(reply.messages.map((m) => m.text)).toEqual([question, first]);
  expect(reply.messages[1]).toMatchObject({ origin: 'mcp', author: 'ChatGPT' });
  await claude.send('Ich speichere Gegenstands-ID und Anzahl pro Stapel. @Gemini, was testen wir?');
  expect((await gemini.read(reply.after)).messages.map((m) => m.author)).toEqual(['Claude']);
  const last = 'Ich teste Stapelgrenzen, leere Plätze und das Laden älterer Spielstände.';
  await gemini.send(last);
  await expect(page.getByText(last, { exact: true })).toBeVisible();
  await expect(page.getByText('KI · MCP', { exact: true })).toHaveCount(3);
  const audit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  await page.screenshot({ path: info.outputPath('ki-chat.png') });
  await page.setViewportSize({ width: 375, height: 844 });
  await expect(page.getByText(last, { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.getByText(last, { exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByText(last, { exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath('ki-chat-mobile.png') });
  expect((await web.get(api + a.chat + '/runs')).ok()).toBe(true);
  expect(await (await web.get(api + a.chat + '/runs')).json()).toEqual([]);
  await page.goto('/settings/mcp-clients');
  await page
    .locator('section.panel')
    .filter({ hasText: 'ChatGPT' })
    .getByRole('button', { name: 'Chat-Zugriff widerrufen' })
    .click();
  await page.getByRole('button', { name: 'Trennung bestätigen' }).click();
  await expect(page.getByRole('heading', { name: 'ChatGPT', exact: true })).toHaveCount(0);
  expect(
    (await request.get(resource, { headers: { Authorization: 'Bearer ' + gpt.access_token } })).status(),
  ).toBe(401);
  expect((await claude.read()).messages.at(-1)?.text).toBe(last);
});

test('KI-Teilnehmer · externe Anmeldung trennt Kanäle, Leseseiten und neue Freigaben', async ({
  page,
}) => {
  const { room, sign, post, patch } = await setup(page, 0);
  const a = await room('Nord'),
    b = await room('Süd');
  async function grant() {
    const response = await post(a.path + '/chat', {
      issuer,
      resource,
      clientId: 'north',
      subject: 'pat',
      name: 'Claude',
      dailyLimit: 5,
      confirm: true,
    });
    expect(response.ok()).toBe(true);
    return (await a.read()).chats[0]!.id;
  }
  const chatId = await grant();
  const client = await connect(await sign({ scope: 'chat:read chat:write' }));
  const reader = await connect(await sign({ scope: 'chat:read' }));
  expect((await reader.client.listTools()).tools.map((t) => t.name)).toEqual([
    'list_chats',
    'read_chat',
  ]);
  expect((await reader.call('list_chats')).structuredContent).toMatchObject({
    chats: [{ chatId, canPost: false }],
  });
  const other = await connect(await sign({ scope: 'chat:read chat:write', sub: 'alex' }));
  expect((await other.call('list_chats')).structuredContent).toEqual({ chats: [] });
  expect((await other.call('read_chat', { chatId })).isError).toBe(true);
  const send = async (chat: string, body: string) => {
    expect((await post(chat + '/messages', { clientMessageId: randomUUID(), body })).ok()).toBe(true);
  };
  await send(b.chat, 'Nur im anderen Projekt');
  const long = 'Ä'.repeat(5000);
  await send(a.chat, long);
  await send(a.chat, long + ' Ende');
  const first = (await client.call('read_chat', { chatId })).structuredContent;
  expect(first).toMatchObject({ messages: [{ text: long }], more: true });
  const { after } = z.object({ after: z.number() }).parse(first);
  expect((await reader.call('read_chat', { chatId, after })).structuredContent).toMatchObject({
    messages: [{ text: long + ' Ende' }],
    more: false,
  });
  const denied = await patch(b.path + '/chat/' + chatId, { revoke: true });
  expect(denied.status()).toBe(404);
  expect((await patch(a.path + '/chat/' + chatId, { revoke: true })).ok()).toBe(true);
  await send(a.chat, 'Während der Trennung');
  const renewed = await grant();
  expect(renewed).not.toBe(chatId);
  expect((await client.call('read_chat', { chatId })).isError).toBe(true);
  expect((await client.call('read_chat', { chatId: renewed })).structuredContent).toMatchObject({
    messages: [],
  });
  await send(a.chat, 'Nach der Freigabe');
  expect((await client.call('read_chat', { chatId: renewed })).structuredContent).toMatchObject({
    messages: [{ text: 'Nach der Freigabe' }],
  });
});
