import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { channel, id, feed, project, state } from '../../libs/contracts/relay.ts';
import { agentProfile, agentPreview, testConnection } from '../../libs/contracts/agents.ts';
import { Instance, origin, payload } from './instance.ts';

const instance = new Instance();
const headers = { Origin: origin };
const api = origin + '/api/v1/';
const owner = { name: 'Mira', email: 'mira@example.org', password: randomUUID() };
const dev = { name: 'Alex', email: 'alex@example.org', password: randomUUID() };
const post = async (client: APIRequestContext, path: string, data: unknown) =>
  client.post(api + path, { data: await payload(client, path, data), headers });
const login = async (client: APIRequestContext, data: typeof owner) => {
  expect(
    (
      await client.post(origin + '/api/auth/sign-in/email', {
        data: await payload(client, 'auth/sign-in/email', data),
        headers,
      })
    ).ok(),
  ).toBe(true);
};
const read = async <T>(client: APIRequestContext, path: string, schema: z.ZodType<T>) =>
  schema.parse(await (await client.get(api + path)).json());
async function checkContrast(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
}

test.beforeAll(async ({ request }) => {
  await instance.start();
  expect(
    (await post(request, 'setup', { ...owner, instance: 'Studio Nord', token: instance.code })).ok(),
  ).toBe(true);
  await login(request, owner);
  expect((await post(request, 'projects', { name: 'Roblox' })).ok()).toBe(true);
});
test.afterAll(() => instance.dispose());
test.beforeEach(async ({ page }) => {
  await login(page.request, owner);
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.goto('/');
  await expect(page.getByText('Live verbunden')).toBeVisible();
});

test('Atlas als Projektleitung einrichten und als Entwickler lokale Vorschauen prüfen', async ({
  page,
  browser,
}, info) => {
  const lead = page.request;
  const [room] = (await read(lead, 'state', state)).projects;
  if (!room) throw new Error('Projekt fehlt');
  const base = 'projects/' + room.id;
  const agents = base + '/agents';
  const [main] = await read(lead, base + '/channels', channel.array());
  if (!main) throw new Error('Kanal fehlt');
  const chat = 'channels/' + main.id;
  const posts = chat + '/messages';
  const send = async (body: string, extra: object = {}, path = posts) =>
    z
      .object({ id })
      .parse(await (await post(lead, path, { clientMessageId: randomUUID(), body, ...extra })).json())
      .id;
  const invite = await post(lead, base + '/invitations', { email: dev.email, role: 'developer' });
  const token = new URL(z.object({ url: z.url() }).parse(await invite.json()).url).hash.slice(1);
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 940 } });
  const developer = await context.newPage();
  const remote: string[] = [];
  developer.on('request', (req) => {
    if (new URL(req.url()).origin !== origin) remote.push(req.url());
  });
  const client = developer.request;
  expect(
    (await post(client, 'invitations/accept', { name: dev.name, password: dev.password, token })).ok(),
  ).toBe(true);
  await login(client, dev);
  await developer.goto('/');
  await expect(developer.getByText('Live verbunden')).toBeVisible();
  expect(await read(client, agents, agentProfile.array())).toEqual([]);
  const note = await send('Gleichartige Gegenstände dürfen gestapelt werden.');
  const knowledge = await send('Inventar beim Verlassen speichern.', { kind: 'knowledge' });
  await send('Entwickle ein Inventar mit 30 Plätzen.', { kind: 'task' });
  const initial = await read(client, posts, feed);
  const task = initial.entries.find((e) => e.kind === 'task');
  const rule = initial.entries.find((e) => e.kind === 'knowledge');
  if (!task || !rule) throw new Error('Einträge fehlen');
  await expect(developer.getByText('Entwickle ein Inventar mit 30 Plätzen.')).toBeVisible();
  await expect(developer.getByRole('button', { name: 'Atlas fragen' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Agent anlegen' }).click();
  const editor = page.getByRole('dialog');
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('Atlas');
  await editor.getByRole('button', { name: 'Agent anlegen' }).click();
  await expect(editor).toHaveCount(0);
  const ask = developer.getByRole('button', { name: 'Atlas fragen' });
  await expect(ask).toBeVisible();
  const [atlas] = await read(client, agents, agentProfile.array());
  if (!atlas) throw new Error('Atlas fehlt');
  expect(atlas.connection).toEqual(testConnection);
  expect(atlas.lead).toBe(true);
  const draft = { name: 'Nova', lead: false, instructions: 'Prüfe die Speicherung.' };
  expect((await post(client, agents, draft)).status()).toBe(403);
  expect(
    (await client.patch(api + base + '/openai', { headers, data: { enabled: true } })).status(),
  ).toBe(403);
  expect((await client.patch(api + 'billing/openai', { headers, data: {} })).status()).toBe(403);
  expect((await client.get(api + base + '/openai')).status()).toBe(403);
  const path = chat + '/entries/' + task.id + '/preview';
  const selection = { profileId: atlas.id, version: 1, revision: 1, sourceIds: [note] };
  const prepare = async () => agentPreview.parse(await (await post(client, path, selection)).json());
  const run = (previewId: string, who = client) => post(who, path + '/' + previewId + '/simulate', {});
  const hidden = channel.parse(
    await (await post(lead, base + '/channels', { name: 'Intern', private: true, members: [] })).json(),
  );
  const secret = await send('Vertraulich', {}, 'channels/' + hidden.id + '/messages');
  const denied = async (sourceId: string) => {
    const res = await post(client, path, { ...selection, sourceIds: [note, sourceId] });
    expect(res.status()).toBe(404);
    return res.text();
  };
  const unknown = await denied(randomUUID());
  expect(await denied(secret)).toEqual(unknown);
  expect(await denied(knowledge)).toEqual(unknown);
  const other = project.parse(await (await post(lead, 'projects', { name: 'Privat' })).json());
  const unrelated = agentProfile.parse(
    await (await post(lead, 'projects/' + other.id + '/agents', draft)).json(),
  );
  expect((await post(client, path, { ...selection, profileId: unrelated.id })).status()).toBe(404);
  expect(
    (
      await lead.patch(api + chat + '/entries/' + rule.id, {
        headers,
        data: { confirm: true, revision: 1 },
      })
    ).ok(),
  ).toBe(true);
  await expect(developer.getByText('Bestätigt von Mira')).toBeVisible();
  await expect(page.getByRole('button', { name: /Atlas.*bearbeiten/ })).toBeVisible();
  await expect(page.getByText('Bestätigt von Mira')).toBeVisible();
  await page.screenshot({ path: info.outputPath('graphit.png') });
  await ask.click();
  const dialog = developer.getByRole('dialog');
  await expect(dialog.getByText('0,00')).toBeVisible();
  await expect(dialog.getByText('Modell relay-test-v1')).toBeVisible();
  await expect(dialog.getByText('Auftrag · Revision 1')).toBeVisible();
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await read(client, posts, feed)).messages).toEqual(initial.messages);
  await ask.click();
  await dialog.locator('summary').click();
  await dialog.getByRole('checkbox', { name: /Gleichartige/ }).check();
  await dialog.getByRole('checkbox', { name: /Bestätigtes Wissen/ }).check();
  await dialog.locator('summary').click();
  await expect(dialog.locator('section')).toHaveCount(4);
  await checkContrast(developer);
  await developer.screenshot({ path: info.outputPath('vorschau.png') });
  await developer.setViewportSize({ width: 320, height: 680 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Simulation testen' }).click();
  await expect(dialog.getByText('Simulation abgeschlossen')).toBeVisible();
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  await developer.setViewportSize({ width: 390, height: 844 });
  await expect(ask).toBeVisible();
  await developer.screenshot({ path: info.outputPath('mobil.png') });
  expect((await read(client, posts, feed)).messages).toEqual(initial.messages);
  expect(remote).toEqual([]);

  const preview = await prepare();
  expect(preview.sources.map((s) => s.id)).toEqual([note]);
  expect((await run(preview.id, lead)).status()).toBe(404);
  await instance.expirePreview(preview.id);
  expect((await run(preview.id)).status()).toBe(404);
  const withKnowledge = agentPreview.parse(
    await (await post(client, path, { ...selection, sourceIds: [knowledge] })).json(),
  );
  await send('Neue Regel', { kind: 'knowledge', entryId: rule.id, revision: 1 });
  expect((await run(withKnowledge.id)).status()).toBe(404);
  expect(await denied(knowledge)).toEqual(unknown);
  const outdated = await prepare();
  const edit = { headers, data: { ...draft, name: 'Atlas', version: 1, active: true, lead: true } };
  expect((await lead.patch(api + agents + '/' + atlas.id, edit)).status()).toBe(200);
  expect((await lead.patch(api + agents + '/' + atlas.id, edit)).status()).toBe(409);
  expect((await run(outdated.id)).status()).toBe(409);
  selection.version++;
  const previous = await prepare();
  await send('40 Plätze', { kind: 'task', entryId: task.id, revision: 1 });
  expect((await run(previous.id)).status()).toBe(409);
  expect((await post(client, path, selection)).status()).toBe(409);
  selection.revision++;
  const valid = await prepare();
  const target = (await read(client, 'state', state)).user?.id;
  expect(
    (await lead.patch(api + base + '/members/' + target, { headers, data: { role: 'guest' } })).ok(),
  ).toBe(true);
  expect((await run(valid.id)).status()).toBe(403);
  expect((await post(client, path, selection)).status()).toBe(403);
  expect((await client.get(api + agents)).status()).toBe(403);
  await context.close();
  const nova = agentProfile.parse(await (await post(lead, agents, { ...draft, lead: true })).json());
  const all = await read(lead, agents, agentProfile.array());
  expect(all.filter((a) => a.lead).map((a) => a.id)).toEqual([nova.id]);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Nova fragen' })).toBeVisible();
  await page.getByRole('button', { name: 'Nova fragen' }).click();
  await expect(editor.getByRole('combobox')).toHaveValue(nova.id);
  await editor.getByRole('combobox').selectOption(atlas.id);
  await expect(editor.getByText('Atlas · Version 2')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await page.getByRole('button', { name: /Atlas.*bearbeiten/ }).click();
  await editor.getByLabel('Profil aktiv').uncheck();
  await editor.getByRole('button', { name: 'Änderungen speichern' }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.locator('.wide').getByText(/Inaktiv/)).toBeVisible();
  expect((await post(lead, path, selection)).status()).toBe(404);
});

test('Glasmodus in Graphit und Frost mit mobilen Seitenleisten und reduzierter Transparenz', async ({
  page,
}, info) => {
  const panel = page.locator('.glass-panel:visible');
  const glass = async (enabled: boolean, count = 2) => {
    await expect(panel).toHaveCount(count);
    for (const element of await panel.all()) {
      await expect(element).toHaveCSS(
        'backdrop-filter',
        enabled ? /blur\(30px\) saturate\(1.15\)/ : 'none',
      );
    }
    await expect(page.locator('.column')).toHaveCSS('background-color', /rgb\(/);
    if (count === 2) {
      const active = page.locator('.wide .row.active');
      await active.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(active).toBeFocused();
      await expect(active).toHaveCSS('outline-style', 'solid');
    }
  };
  const settings = page.getByRole('link', { name: /^Ansicht / });
  await glass(true);
  await checkContrast(page);
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await settings.click();
  const toggle = page.getByLabel('Transparenz reduzieren');
  await toggle.check();
  await page.getByRole('link', { name: 'Zurück zum Projekt' }).click();
  await glass(false);
  await checkContrast(page);
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await settings.click();
  await page.getByRole('button', { name: 'Frost aktivieren' }).click();
  await page.reload();
  await expect(toggle).toBeChecked();
  await page.getByRole('link', { name: 'Zurück zum Projekt' }).click();
  await glass(false);
  await checkContrast(page);
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await settings.click();
  await toggle.uncheck();
  await page.getByRole('link', { name: 'Zurück zum Projekt' }).click();
  await glass(true);
  await page.screenshot({ path: info.outputPath('frost.png') });
  await checkContrast(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
  });
  await glass(false);
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });
  await glass(true);
  await page.getByRole('button', { name: 'Details schließen' }).click();
  await page.getByRole('button', { name: 'Projektdetails' }).click();
  await glass(true);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 820 });
    await page.getByRole('button', { name: 'Navigation öffnen' }).click();
    await glass(true, 1);
    await page.getByRole('button', { name: 'Navigation schließen' }).click();
    await page.getByRole('button', { name: 'Projektdetails' }).click();
    await glass(true, 1);
    await page.getByRole('button', { name: 'Details schließen' }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});
