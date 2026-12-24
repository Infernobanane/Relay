import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import { state, channel, feed, attachment, id, team } from '../../libs/contracts/relay.ts';
import { Instance, origin, payload } from './instance.ts';
const instance = new Instance();
const headers = { Origin: origin };
const password = randomUUID();
const api = origin + '/api/v1/';
const owner = { email: 'leitung@example.org', name: 'Mira', password };
const invitee = { email: 'dev@example.org', name: 'Alex', password: randomUUID() };
const errors: string[] = [];
test.describe.configure({ mode: 'serial' });
test.beforeAll(() => instance.start());
test.afterAll(() => instance.dispose());

const read = async <T>(client: APIRequestContext, path: string, schema: z.ZodType<T>) => {
  const response = await client.get(api + path);
  expect(response.ok()).toBeTruthy();
  return schema.parse(await response.json());
};
const post = async (client: APIRequestContext, path: string, data: unknown) =>
  client.post(api + path, { data: await payload(client, path, data), headers });
async function login(page: Page, person: typeof owner) {
  await page.goto('/login');
  await page.getByLabel('E-Mail-Adresse').fill(person.email);
  await page.locator('input[name=password]').fill(person.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await page.waitForURL(origin + '/');
}
async function checkPage(page: Page) {
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
}
async function createProject(page: Page, name: string) {
  await page.getByRole('button', { name: 'Projekt erstellen', exact: true }).click();
  await page.getByLabel('Projektname').fill(name);
  await page.getByRole('dialog').getByRole('button', { name: 'Projekt erstellen' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'allgemein', exact: true })).toBeVisible();
  const data = await read(page.request, 'state', state);
  const item = data.projects.find((p) => p.name === name);
  if (!item) throw new Error('Projekt fehlt');
  expect(item.role).toBe('lead');
  const [main] = await read(page.request, 'projects/' + item.id + '/channels', channel.array());
  if (!main) throw new Error('Kanal fehlt');
  return { id: item.id, channel: main.id };
}
const message = (body: string) => ({ body, clientMessageId: randomUUID() });
async function sendFile(client: APIRequestContext, target: string, name: string, data: Buffer) {
  const res = await client.post(api + 'channels/' + target + '/uploads?name=' + name, { data, headers });
  expect(res.status()).toBe(201);
  const file = attachment.parse(await res.json());
  const sent = await post(client, 'channels/' + target + '/messages', {
    ...message('Anhang'),
    files: [file.id],
  });
  expect(sent.status()).toBe(201);
  return file;
}

test('Privates Team, Chat, Medien, Revisionen und Rechte nach einem Neustart', async ({
  browser,
  page,
}) => {
  const alice = page.request;
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Instanz einrichten' })).toBeVisible();
  await checkPage(page);
  await page.getByRole('button', { name: 'Frost aktivieren' }).click();
  await checkPage(page);
  const data = { ...owner, instance: 'Studio Nord', token: instance.code };
  expect((await alice.post(api + 'setup', { data })).status()).toBe(403);
  expect((await alice.post(origin + '/api/auth/sign-up/email', { data: owner, headers })).status()).toBe(
    404,
  );
  const race = await Promise.all([post(alice, 'setup', data), post(alice, 'setup', data)]);
  expect(race.map((r) => r.status()).sort()).toEqual([201, 409]);
  await login(page, owner);
  const hidden = await createProject(page, 'Privat');
  const shared = await createProject(page, 'Roblox');
  const project = 'projects/' + shared.id;
  const chat = 'channels/' + shared.channel;
  const privateChannel = await post(alice, project + '/channels', {
    name: 'Nur Leitung',
    private: true,
    members: [],
  });
  const secret = channel.parse(await privateChannel.json());
  await page.getByRole('link', { name: 'Mitglieder', exact: true }).click();
  await page.getByLabel('E-Mail-Adresse').fill(invitee.email);
  await page.getByRole('button', { name: 'Link erstellen' }).click();
  const link = await page.getByLabel('Einladungslink').inputValue();
  const token = new URL(link).hash.slice(1);
  const context = await browser.newContext({ baseURL: origin });
  const guest = await context.newPage();
  guest.on('pageerror', (error) => errors.push(error.message));
  const bob = guest.request;
  await guest.goto(link);
  await expect(guest.getByText('Roblox', { exact: true })).toBeVisible();
  await guest.reload();
  await guest.getByLabel('Dein Name').fill(invitee.name);
  await guest.locator('input[name=password]').fill(invitee.password);
  await guest.getByRole('button', { name: 'Einladung annehmen' }).click();
  await expect(guest.getByLabel('Beitrag', { exact: true })).toBeVisible();
  const accepted = await read(bob, 'state', state);
  expect(accepted.projects.map((p) => p.name)).toEqual(['Roblox']);
  expect(accepted.projects[0]?.role).toBe('developer');
  expect((await post(bob, 'invitations/accept', { token })).status()).toBe(404);
  expect((await bob.get(api + 'projects/' + hidden.id)).status()).toBe(404);
  expect((await bob.get(api + 'channels/' + secret.id + '/messages')).status()).toBe(404);
  expect(
    (await post(bob, project + '/invitations', { email: 'fake@example.org', role: 'lead' })).status(),
  ).toBe(403);
  expect((await post(bob, 'projects', { name: 'Unzulässig' })).status()).toBe(403);
  expect(
    await guest.evaluate(
      (cid) =>
        new Promise<boolean>((resolve) => {
          const ws = new WebSocket('ws://localhost:4399/api/v1/live/' + cid);
          ws.onopen = () => {
            ws.close();
            resolve(true);
          };
          ws.onerror = () => resolve(false);
        }),
      hidden.channel,
    ),
  ).toBe(false);
  for (const testCase of ['expired', 'revoked']) {
    const email = testCase + '@example.org';
    const res = await post(alice, project + '/invitations', { role: 'guest', email });
    const unused = new URL(z.object({ url: z.url() }).parse(await res.json()).url).hash.slice(1);
    if (testCase === 'expired') await instance.expire(email);
    else {
      const pending = await read(alice, project + '/team', team);
      const invitation = pending.invitations.find((item) => item.email === email);
      expect(
        (await alice.delete(api + project + '/invitations/' + invitation?.id, { headers })).status(),
      ).toBe(200);
    }
    expect((await post(bob, 'invitations/accept', { token: unused })).status()).toBe(404);
  }
  await page.goto('/');
  await expect(page.getByText('Live verbunden')).toBeVisible();
  await checkPage(page);
  await guest.getByLabel('Beitrag', { exact: true }).fill('Wir sind verbunden');
  await guest.getByRole('button', { name: 'Senden' }).click();
  await expect(page.getByText('Wir sind verbunden')).toBeVisible();
  const task = { ...message('30 Plätze'), kind: 'task' };
  const posts = await Promise.all([
    post(bob, chat + '/messages', task),
    post(bob, chat + '/messages', task),
  ]);
  const responses = await Promise.all(
    posts.map(async (res) => z.object({ id }).parse(await res.json())),
  );
  expect(responses[0]).toEqual(responses[1]);
  const [entry] = (await read(alice, chat + '/messages', feed)).entries;
  if (!entry) throw new Error('Aufgabe fehlt');
  expect(
    (
      await post(bob, chat + '/messages', {
        ...message('40 Plätze'),
        kind: 'task',
        entryId: entry.id,
        revision: 1,
      })
    ).status(),
  ).toBe(201);
  expect(
    (
      await alice.patch(api + chat + '/entries/' + entry.id, {
        headers,
        data: { revision: 1, done: true },
      })
    ).status(),
  ).toBe(409);
  const updatedTask = page.getByRole('article').filter({ hasText: '40 Plätze' });
  await expect(updatedTask.getByText('Auftrag · Revision 2')).toBeVisible();
  await expect(
    page.getByRole('article').filter({ hasText: '30 Plätze' }).getByText('Veraltet'),
  ).toBeVisible();
  const assigned = page.waitForResponse(
    (response) =>
      response.url().endsWith('/entries/' + entry.id) && response.request().method() === 'PATCH',
  );
  await updatedTask.getByLabel('Aufgabe zuweisen').selectOption({ label: invitee.name });
  expect((await assigned).status()).toBe(200);
  await page.reload();
  await expect(page.getByLabel('Aufgabe zuweisen')).toHaveValue(accepted.user?.id ?? 'missing');
  const png = await page.screenshot({ clip: { x: 0, y: 0, width: 20, height: 20 } });
  const privateFile = await sendFile(alice, hidden.channel, 'geheim.png', png);
  const denied = await bob.get(api + 'attachments/' + privateFile.id, {
    headers: { Range: 'bytes=0-9' },
  });
  expect(denied.status()).toBe(404);
  expect(await denied.text()).not.toContain('geheim.png');
  expect(
    (
      await bob.post(api + chat + '/uploads?name=falsch.png', {
        data: Buffer.from('Kein Bild'),
        headers,
      })
    ).status(),
  ).toBe(415);
  const image = await sendFile(bob, shared.channel, 'team.png', png);
  await expect(page.getByAltText('team.png')).toBeVisible();
  const video = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=64x64:d=0.5',
    '-c:v',
    'libvpx',
    '-f',
    'webm',
    'pipe:1',
  ]);
  const clip = await sendFile(alice, shared.channel, 'team.webm', video);
  const range = await bob.get(api + 'attachments/' + clip.id, { headers: { Range: 'bytes=0-9' } });
  expect(range.status()).toBe(206);
  expect(await range.body()).toHaveLength(10);
  await expect(guest.locator('video')).toBeVisible();
  await instance.restart();
  expect((await post(alice, 'setup', data)).status()).toBe(409);
  expect((await read(bob, 'state', state)).projects).toEqual(accepted.projects);
  expect((await read(bob, chat + '/messages', feed)).entries[0]?.revision).toBe(2);
  expect((await bob.get(api + 'attachments/' + image.id)).status()).toBe(200);
  await guest.reload();
  await expect(guest.getByText('40 Plätze')).toBeVisible();
  await page.goto('/settings/members');
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Entfernen' }).click();
  await expect(guest.getByText('Keine freigegebenen Projekte')).toBeVisible();
  expect((await bob.get(api + chat + '/messages')).status()).toBe(404);
  expect((await bob.get(api + 'attachments/' + clip.id)).status()).toBe(404);
  await instance.restart();
  expect((await read(bob, 'state', state)).projects).toHaveLength(0);
  expect((await read(alice, 'state', state)).projects).toHaveLength(2);
  await context.clearCookies();
  await login(guest, invitee);
  await expect(guest.getByText('Keine freigegebenen Projekte')).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});

test('Bestehendes Konto, parallele Annahme, Gastrolle, Wissen und Kontosperre', async ({
  browser,
  page,
}) => {
  await login(page, owner);
  const alice = page.request;
  const info = await read(alice, 'state', state);
  const item = info.projects.find((p) => p.name === 'Roblox');
  if (!item) throw new Error('Projekt fehlt');
  const base = 'projects/' + item.id;
  const [main] = await read(alice, base + '/channels', channel.array());
  if (!main) throw new Error('Kanal fehlt');
  const chat = 'channels/' + main.id;
  const invite = await post(alice, base + '/invitations', { role: 'guest', email: invitee.email });
  const token = new URL(z.object({ url: z.url() }).parse(await invite.json()).url).hash.slice(1);
  const context = await browser.newContext({ baseURL: origin });
  const guest = await context.newPage();
  const bob = guest.request;
  expect((await post(bob, 'invitations/accept', { token, password: randomUUID() })).status()).toBe(403);
  await login(guest, invitee);
  const results = await Promise.all([
    post(bob, 'invitations/accept', { token }),
    post(bob, 'invitations/accept', { token }),
  ]);
  expect(results.map((r) => r.status()).sort()).toEqual([201, 404]);
  const member = await read(bob, 'state', state);
  const target = member.user?.id;
  expect(member.projects[0]?.role).toBe('guest');
  expect((await post(bob, chat + '/messages', message('Nur lesend'))).status()).toBe(403);
  expect(
    (
      await alice.patch(api + base + '/members/' + target, { headers, data: { role: 'developer' } })
    ).status(),
  ).toBe(200);
  expect(
    (
      await post(bob, chat + '/messages', {
        ...message('40 Plätze bleiben bestehen.'),
        kind: 'knowledge',
      })
    ).status(),
  ).toBe(201);
  const entry = (await read(alice, chat + '/messages', feed)).entries.find(
    (e) => e.kind === 'knowledge',
  );
  if (!entry) throw new Error('Wissen fehlt');
  const confirm = { headers, data: { confirm: true, revision: 1 } };
  expect((await bob.patch(api + chat + '/entries/' + entry.id, confirm)).status()).toBe(403);
  expect((await alice.patch(api + chat + '/entries/' + entry.id, confirm)).status()).toBe(200);
  expect(
    (await read(bob, chat + '/messages', feed)).entries.find((e) => e.id === entry.id)?.approvedBy,
  ).toBe(owner.name);
  expect(
    (await alice.patch(api + 'users/' + target, { headers, data: { blocked: true } })).status(),
  ).toBe(200);
  expect((await bob.get(api + chat + '/messages')).status()).toBe(401);
  expect(
    (await alice.patch(api + 'users/' + target, { headers, data: { blocked: false } })).status(),
  ).toBe(200);
  expect((await bob.get(api + chat + '/messages')).status()).toBe(401);
  await context.close();
});
