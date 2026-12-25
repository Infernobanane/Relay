import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { z } from 'zod';
import { integrationStatus } from '../../libs/contracts/integrations.ts';
import { project, state } from '../../libs/contracts/relay.ts';
import { Instance, origin, payload } from './instance.ts';

const api = origin + '/api/v1/';
const headers = { Origin: origin };
const loginPath = 'auth/sign-in/email';
const owner = { email: 'mira@example.org', password: randomUUID() };
const post = async (client: APIRequestContext, path: string, value: unknown) =>
  client.post((path === loginPath ? origin + '/api/' : api) + path, {
    headers,
    data: await payload(client, path, value),
  });
const load = async (client: APIRequestContext) =>
  state.parse(await (await client.get(api + 'state')).json());
const link = (page: Page, name: string) =>
  page.getByRole('link', { name: new RegExp('^' + name + '( |$)') });
async function check(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
}

let instance: Instance;
test.beforeEach(async ({ page }) => {
  instance = new Instance();
  await instance.start(0);
  expect(
    (
      await post(page.request, 'setup', {
        ...owner,
        name: 'Mira',
        instance: 'Studio Nord',
        token: instance.code,
      })
    ).ok(),
  ).toBe(true);
  expect((await post(page.request, loginPath, owner)).ok()).toBe(true);
});
test.afterEach(async () => instance.dispose());

test('Einstellungen, Projektwahl, Beitragsart und Tastaturfokus', async ({ page }, info) => {
  await page.setViewportSize({ width: 1250, height: 940 });
  await page.goto('/');
  const picker = page.getByRole('combobox', { name: 'Projekt wählen' });
  await expect(picker).toHaveText('Projekt wählen');
  await expect(picker).toBeDisabled();
  const client = page.request;
  for (const name of ['Roblox', 'Studio Nord'])
    expect((await post(client, 'projects', { name })).ok()).toBe(true);
  await page.reload();
  await expect(picker).toHaveText('Roblox');
  const offsets = await picker.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [
      el.querySelector('span')!.getBoundingClientRect().left - box.left,
      box.right - el.querySelector('svg')!.getBoundingClientRect().right,
    ];
  });
  expect(offsets[0]).toBe(offsets[1]);
  await expect(page.getByRole('navigation', { name: 'Verwaltung' }).getByRole('link')).toHaveCount(2);
  await expect(link(page, 'MCP-Clients')).toHaveCount(0);
  await picker.click();
  await expect(picker).toHaveCSS('outline-style', 'none');
  await expect(page.getByRole('option', { name: 'Roblox' })).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: info.outputPath('projekte.png') });
  await page.getByRole('option', { name: 'Studio Nord' }).click();
  await expect(picker).toHaveText('Studio Nord');
  await picker.press('Enter');
  await picker.press('Home');
  await picker.press('Enter');
  await expect(picker).toHaveText('Roblox');
  const field = page.getByRole('textbox', { name: 'Beitrag', exact: true });
  await field.click();
  await page.keyboard.type('Hallo');
  await expect(field).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(field).toBeFocused();
  await expect(field).toHaveCSS('outline-style', 'solid');
  const mode = page.getByRole('combobox', { name: 'Beitragsart' });
  await mode.click();
  await page.screenshot({ path: info.outputPath('beitrag.png') });
  await mode.press('End');
  await mode.press('Escape');
  await expect(mode).toHaveText('Nachricht');
  await mode.press('Enter');
  await mode.press('ArrowDown');
  await mode.press('Enter');
  await expect(mode).toHaveText('Auftrag');
  await page.getByRole('button', { name: 'Senden', exact: true }).click();
  await expect(mode).toHaveText('Nachricht');
  await expect(page.locator('article').getByText(/Auftrag · Revision/)).toBeVisible();
  await mode.click();
  await page.getByRole('option', { name: 'Wissen' }).click();
  await expect(field).toHaveAttribute('placeholder', 'Entscheidung vorschlagen …');
  await link(page, 'Einstellungen').click();
  await expect(page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('einstellungen.png') });
  await check(page);
  await link(page, 'Sitzungen').click();
  await expect(page.getByText('Dieses Gerät')).toBeVisible();
  await expect(page.getByLabel('Transparenz reduzieren')).toHaveCount(0);
  await link(page, 'Alle Einstellungen').click();
  await link(page, 'Ansicht').click();
  await expect(page.getByText('Dieses Gerät')).toHaveCount(0);
  const hex = page.getByLabel('Hex-Farbwert');
  await hex.fill('#b5a2ff');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('accent'))).toBe('#b5a2ff');
  await page.reload();
  await expect(hex).toHaveValue('#b5a2ff');
  await expect(page.locator('.wide .preferences .active')).toHaveCSS('color', 'rgb(181, 162, 255)');
  await page.screenshot({ path: info.outputPath('ansicht.png') });
  await check(page);
  await page.getByRole('button', { name: 'Frost aktivieren' }).click();
  await hex.fill('#ffffff');
  await check(page);
  await page.getByRole('button', { name: 'Zurücksetzen' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('accent'))).toBeNull();
  await expect(hex).toHaveValue('#08745c');
  await page.setViewportSize({ width: 320, height: 760 });
  await page.screenshot({ path: info.outputPath('ansicht-mobil.png') });
  await expect(page.locator('.scroll')).toBeVisible();
  expect(await page.locator('.scroll').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Navigation öffnen' }).click();
  await picker.click();
  await page.getByRole('option', { name: 'Studio Nord' }).click();
  await expect(picker).toHaveText('Studio Nord');
  await link(page, 'Einstellungen').click();
  await link(page, 'Mein Konto').click();
  await expect(page.getByLabel('Anzeigename')).toBeVisible();
  await page.screenshot({ path: info.outputPath('konto-mobil.png') });
  expect(await page.locator('.scroll').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('Mein Konto schützt Zugangsdaten, Sitzungen und private Profilbilder', async ({
  page,
  request,
  browser,
}, info) => {
  const client = page.request;
  const shared = project.parse(await (await post(client, 'projects', { name: 'Roblox' })).json());
  const second = await browser.newContext();
  expect((await post(second.request, loginPath, owner)).ok()).toBe(true);
  const chat = await second.newPage();
  await chat.goto(origin + '/');
  await expect(chat.getByText('Live verbunden')).toBeVisible();
  await chat.getByRole('textbox', { name: 'Beitrag', exact: true }).fill('Hallo Team');
  await chat.getByRole('button', { name: 'Senden', exact: true }).click();
  await expect(chat.getByRole('article')).toContainText('Hallo Team');
  expect(
    (await request.patch(api + 'account/name', { headers, data: { name: 'Fremd' } })).status(),
  ).toBe(401);
  expect(
    (
      await client.patch(api + 'account/name', { headers, data: { name: 'Fremd', owner: true } })
    ).status(),
  ).toBe(400);
  await page.goto('/settings/account');
  await page.getByLabel('Anzeigename').fill('Mira König');
  await page.getByRole('button', { name: 'Name speichern' }).click();
  await expect(page.locator('.wide .profile')).toContainText('Mira König');
  await expect(chat.getByRole('article')).toContainText('Mira König');
  const invalid = await client.post(api + 'account/avatar', {
    headers: { ...headers, 'Content-Type': 'image/png' },
    data: Buffer.from('<svg/>'),
  });
  expect(invalid.status()).toBe(415);
  const image = await sharp({ create: { width: 320, height: 250, channels: 3, background: '#468bbb' } })
    .png()
    .toBuffer();
  await page
    .locator('relay-account input[type=file]')
    .setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: image });
  await expect(page.getByText('Profilbild gespeichert.')).toBeVisible();
  await expect(page.locator('relay-account img')).toBeVisible();
  const avatar = api + 'avatars/' + (await load(client)).user!.image;
  await expect(chat.locator('article relay-avatar img')).toBeVisible();
  await expect(chat.locator('article relay-avatar img')).toHaveJSProperty('naturalWidth', 192);
  const photo = await client.get(avatar);
  expect(photo.headers()['content-type']).toContain('image/webp');
  expect(await sharp(await photo.body()).metadata()).toMatchObject({ width: 192, height: 192 });
  expect((await request.get(avatar)).status()).toBe(401);
  const guest = { email: 'guest@example.org', password: randomUUID() };
  const invite = await post(client, 'projects/' + shared.id + '/invitations', {
    email: guest.email,
    role: 'guest',
  });
  const token = new URL(z.object({ url: z.string() }).parse(await invite.json()).url).hash.slice(1);
  expect(
    (await post(request, 'invitations/accept', { token, name: 'Gast', password: guest.password })).ok(),
  ).toBe(true);
  expect((await post(request, loginPath, guest)).ok()).toBe(true);
  expect((await request.get(avatar)).ok()).toBe(true);
  const guestId = (await load(request)).user!.id;
  expect(
    (await client.delete(api + 'projects/' + shared.id + '/members/' + guestId, { headers })).ok(),
  ).toBe(true);
  expect((await request.get(avatar)).status()).toBe(404);
  await page.reload();
  await expect(page.locator('relay-account img')).toBeVisible();
  await page.screenshot({ path: info.outputPath('konto.png') });
  await check(page);
  await page.getByRole('button', { name: 'Profilbild entfernen' }).click();
  await expect(page.getByText('Profilbild entfernt.')).toBeVisible();
  expect((await client.get(avatar)).status()).toBe(404);
  await expect(chat.locator('article relay-avatar img')).toHaveCount(0);
  const path = 'account/security';
  const email = 'mira.neu@example.org';
  expect(
    (
      await client.post(api + path, { headers, data: { currentPassword: owner.password, email } })
    ).status(),
  ).toBe(400);
  expect(
    (await post(client, path, { currentPassword: owner.password, email: guest.email })).status(),
  ).toBe(409);
  expect(
    (await post(client, path, { currentPassword: owner.password, newPassword: 'kurz' })).status(),
  ).toBe(400);
  expect((await load(second.request)).user).not.toBeNull();
  const encrypted: string[] = [];
  page.on('request', (req) => {
    if (req.url() === api + path) encrypted.push(req.postData() ?? '');
  });
  await page.getByRole('button', { name: 'E-Mail ändern' }).click();
  const current = page.getByLabel('Aktuelles Passwort');
  await current.fill('falsch');
  await page.getByLabel('Neue E-Mail-Adresse').fill(email);
  await page.getByRole('button', { name: 'E-Mail speichern' }).click();
  await expect(page.getByRole('alert')).toContainText('aktuelle Passwort');
  await current.fill(owner.password);
  await page.getByRole('button', { name: 'E-Mail speichern' }).click();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  expect((await load(second.request)).user).toBeNull();
  await expect(chat).toHaveURL(origin + '/login');
  await chat.close();
  expect((await post(second.request, loginPath, { email, password: owner.password })).ok()).toBe(true);
  const password = randomUUID();
  await page.getByRole('button', { name: 'Passwort ändern' }).click();
  await current.fill(owner.password);
  await page.getByLabel('Neues Passwort').fill(password);
  await page.getByLabel('Passwort wiederholen').fill(password);
  await page.getByRole('button', { name: 'Passwort speichern' }).click();
  await expect(page.getByText('Passwort geändert.')).toBeVisible();
  expect((await load(second.request)).user).toBeNull();
  expect(encrypted).toHaveLength(3);
  for (const body of encrypted) {
    expect(body.includes(password) || body.includes(owner.password) || body.includes(email)).toBe(false);
    expect(body.startsWith('{"encrypted":')).toBe(true);
  }
  expect((await post(second.request, loginPath, { email, password: owner.password })).status()).toBe(
    401,
  );
  expect((await post(second.request, loginPath, { email, password })).ok()).toBe(true);
  expect((await load(second.request)).user).toMatchObject({
    email,
    name: 'Mira König',
    image: null,
    owner: true,
  });
  await second.close();
});

test('KI-Verbindungen · verschlüsselte Schlüssel, Aktivierung und Neustart', async ({ page }, info) => {
  const client = page.request;
  const { id } = project.parse(await (await post(client, 'projects', { name: 'Studio' })).json());
  const status = async () =>
    integrationStatus.parse(await (await client.get(api + 'integrations/' + id)).json());
  const secret = 'test-' + randomUUID();
  await page.setViewportSize({ width: 1320, height: 1000 });
  await page.goto('/settings');
  await link(page, 'KI-Verbindungen').click();
  await expect(page.getByLabel('MCP-Endpunkt')).toHaveValue(origin + '/mcp');
  const panel = page.locator('section.panel').filter({ hasText: 'ChatGPT' });
  await panel.getByText('API-Schlüssel hinzufügen').click();
  await panel.getByLabel(/API-Schlüssel für/).fill(secret);
  const event = page.waitForRequest(api + 'integrations/key');
  await panel.getByText('Speichern', { exact: true }).click();
  expect((await event).postData()).not.toContain(secret);
  await expect(panel.getByText('Gespeichert', { exact: true })).toBeVisible();
  expect(
    (
      await client.post(api + 'integrations/key', {
        headers,
        data: { projectId: id, provider: 'openai', secret },
      })
    ).status(),
  ).toBe(400);
  for (const provider of ['anthropic', 'gemini']) {
    expect((await post(client, 'integrations/key', { projectId: id, provider, secret })).ok()).toBe(
      true,
    );
  }
  await instance.restart(0);
  const all = await status();
  expect(
    all.connections.filter((c) => c.enabled && c.configured && c.source === 'relay' && !c.priced),
  ).toHaveLength(3);
  expect(JSON.stringify(all)).not.toContain(secret);
  const encrypted = await instance.storedCredential('api:openai');
  expect(encrypted).toBeTruthy();
  expect(encrypted).not.toContain(secret);
  await page.reload();
  await expect(panel.getByText('Gespeichert', { exact: true })).toBeVisible();
  await check(page);
  await page.screenshot({ path: info.outputPath('ai.png') });
  await page.getByText('Server verbinden', { exact: true }).click();
  await page.getByLabel('Server-URL').fill('https://localhost/mcp');
  await page.getByText('Werkzeuge abrufen').click();
  await expect(page.getByRole('alert')).toContainText('Der Dienst konnte nicht bestätigt werden');
  await panel.getByText('Trennen', { exact: true }).click();
  await panel.getByText('Trennung bestätigen').click();
  await expect(panel.getByText('Nicht eingerichtet')).toBeVisible();
  expect(await instance.storedCredential('api:openai')).toBeUndefined();
  await page.locator('section.panel').filter({ hasText: 'Claude' }).getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Anthropic · Nur Text' })).toBeVisible();
});
