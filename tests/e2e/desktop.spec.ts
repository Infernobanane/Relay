import { test, expect } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { randomUUID, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { z } from 'zod';
import { Instance, origin, payload } from './instance.ts';
import { project, channel, feed } from '../../libs/contracts/relay.ts';
import { desktopConfig } from '../../libs/contracts/desktop.ts';

const api = origin + '/api/v1/';
const headers = { Origin: origin };
const random = () => randomBytes(32).toString('base64url');

test('Relay Desktop · ChatGPT-Anmeldung, Modellwahl, MCP-Zustimmung, Folgefrage und Stopp', async ({
  page,
  request,
}, info) => {
  const fixture = new Instance();
  mkdirSync(resolve('test-results'), { recursive: true });
  const home = mkdtempSync(resolve('test-results/desktop-'));
  const config = join(home, '.relay-desktop');
  const log = join(home, 'calls.txt');
  mkdirSync(config, { mode: 0o700 });
  writeFileSync(
    join(config, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        Atelier: { command: process.execPath, args: [resolve('tests/e2e/desktop-tool.mjs'), log] },
      },
    }),
  );
  const cli = spawn(
    process.execPath,
    ['--import', './tests/e2e/mock-desktop.mjs', 'apps/desktop/main.ts', origin],
    {
      env: { HOME: home, USERPROFILE: home, PATH: process.env['PATH'] },
    },
  );
  let stdout = '';
  cli.stdout.on('data', (s: Buffer) => {
    stdout += s.toString();
  });
  cli.stderr.on('data', (s: Buffer) => {
    stdout += s.toString();
  });
  const exit = once(cli, 'exit');
  try {
    await fixture.start(0);
    const post = async (path: string, data: object) =>
      page.request.post((path === 'auth/sign-in/email' ? origin + '/api/' : api) + path, {
        data: await payload(page.request, path, data),
        headers,
      });
    const owner = { email: 'mira@example.org', password: randomUUID() };
    expect(
      (
        await post('setup', { ...owner, name: 'Mira', instance: 'Studio Nord', token: fixture.code })
      ).ok(),
    ).toBe(true);
    expect((await post('auth/sign-in/email', owner)).ok()).toBe(true);
    const room = async (name: string) => {
      const p = project.parse(await (await post('projects', { name })).json());
      const [c] = channel
        .array()
        .parse(await (await page.request.get(api + 'projects/' + p.id + '/channels')).json());
      return 'channels/' + c!.id;
    };
    const path = await room('Studio');
    const settings = path + '/desktop';
    const messages = path + '/messages';
    const history = async () => feed.parse(await (await page.request.get(api + messages)).json());
    const state = async () => desktopConfig.parse(await (await page.request.get(api + settings)).json());
    await post(messages, { body: 'Nicht freigegeben', clientMessageId: randomUUID() });
    const local = stdout.match(/http:\/\/127\.0\.0\.1:\d+\/[\w-]+/)?.[0];
    expect(!!local).toBe(true);
    const start = await request.get(local + '/login', { maxRedirects: 0 });
    const params = new URL(start.headers()['location']!).searchParams;
    expect(params.get('client_id')).toBe('dynamic_agent_client');
    expect(params.get('scope')).toContain('chatgpt.tokens.use.direct');
    const callback = new URL(params.get('redirect_uri')!);
    callback.searchParams.set('client_id', 'oaiapp_fixture');
    callback.searchParams.set('code', params.get('nonce')! + '.' + params.get('code_challenge')!);
    expect((await request.get(callback.href)).status()).toBe(400);
    callback.searchParams.set('state', params.get('state')!);
    expect((await request.get(callback.href)).ok()).toBe(true);
    await expect.poll(() => stdout.includes('Einmalcode')).toBe(true);
    await page.setViewportSize({ width: 1400, height: 1020 });
    await page.goto('/settings/ai');
    await page.getByText('Rechner verbinden', { exact: true }).click();
    await page.getByRole('button', { name: 'Einmalcode erstellen' }).click();
    const code = await page.getByLabel(/Einmalcode ·/).inputValue();
    cli.stdin.write(code + '\n');
    const model = page.getByRole('combobox', { name: 'ChatGPT-Modell' });
    await expect(model).toHaveText('Klein', { timeout: 10000 });
    const [channelId, key] = code.split('.');
    const device = (await state()).device!;
    expect(
      (
        await request.post(api + 'desktop/pair', {
          headers,
          data: { channelId, code: key, token: random(), models: device.models, tools: [] },
        })
      ).status(),
    ).toBe(403);
    expect(
      (await request.post(api + 'desktop/sync', { headers, data: { type: 'poll' } })).status(),
    ).toBe(401);
    expect((await history()).desktop).toBeNull();
    await model.click();
    await expect(page.getByRole('option', { name: 'Versteckt' })).toHaveCount(0);
    await page.getByRole('option', { name: 'Groß' }).click();
    await page.getByLabel('Atelier · inspect').check();
    await page.getByLabel(/Ich erlaube die Übermittlung/).check();
    await page.screenshot({ path: info.outputPath('desktop-settings.png') });
    await page.getByRole('button', { name: 'ChatGPT aktivieren' }).click();
    await page.getByRole('link', { name: 'Zum Chat', exact: true }).click();
    await expect(page.getByText('ChatGPT · test-large')).toBeVisible();
    await post(messages, { clientMessageId: randomUUID(), body: 'Nicht freigegeben', kind: 'task' });
    const send = async (body: string) => {
      await page.getByRole('textbox', { name: 'Beitrag', exact: true }).fill(body);
      await page.getByRole('button', { name: 'Senden', exact: true }).click();
    };
    await send('Was ist in meiner Szene?');
    const approve = page.getByRole('button', { name: 'Einmal ausführen' });
    await expect(approve).toBeVisible({ timeout: 12000 });
    await expect(page.getByText('Ich prüfe die Szene.', { exact: true })).toBeVisible();
    expect(existsSync(log)).toBe(false);
    const turn = (await history()).desktop!.turn!;
    expect(
      (
        await post(settings, {
          type: 'decide',
          turn: turn.id,
          id: device.id,
          request: randomUUID(),
          decision: 'accept',
        })
      ).status(),
    ).toBe(409);
    const audit = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
    await page.screenshot({ path: info.outputPath('approval.png') });
    await approve.click();
    await expect(page.getByText(/Die Szene enthält einen Würfel/)).toBeVisible({ timeout: 10000 });
    expect(readFileSync(log, 'utf8')).toBe('Werkstatt\n');
    expect((await history()).messages.at(-1)).toMatchObject({
      origin: 'desktop',
      desktopModel: 'test-large',
    });
    await page.reload();
    await expect(page.getByText('ChatGPT · test-large')).toBeVisible();
    await send('Was war in der Szene?');
    await expect(page.getByText('Ich erinnere mich an den Würfel.')).toBeVisible({ timeout: 10000 });
    await page.setViewportSize({ width: 375, height: 844 });
    await send('Wiederholen');
    await expect(approve).toBeVisible({ timeout: 10000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await page.getByRole('button', { name: 'Ablehnen', exact: true }).click();
    await expect(page.getByText(/Vorgang abgelehnt/)).toBeVisible({ timeout: 10000 });
    await send('Abbrechen');
    await expect(approve).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: 'Stoppen', exact: true }).click();
    await expect(page.getByText(/Gestoppt/)).toBeVisible();
    expect(readFileSync(log, 'utf8')).toBe('Werkstatt\n');
    await page.getByLabel(/ChatGPT antwortet/).uncheck();
    await send('Keine Antwort');
    await expect(page.getByText('Keine Antwort')).toBeVisible();
    expect((await history()).desktop?.turn).toBeNull();
    const other = await room('Anderes Projekt');
    expect(
      (
        await post(other + '/messages', {
          clientMessageId: randomUUID(),
          body: 'Fremd',
          desktopId: device.id,
        })
      ).status(),
    ).toBe(404);
    expect((await post(settings, { type: 'reset', id: device.id })).ok()).toBe(true);
    await page.getByLabel(/ChatGPT antwortet/).check();
    await send('Was war in der Szene?');
    await expect(page.getByText('Neuer Kontext.')).toBeVisible({ timeout: 10000 });
    expect((await post(settings, { type: 'revoke', id: device.id })).ok()).toBe(true);
    await expect(page.getByText('ChatGPT · test-large')).toHaveCount(0);
    expect((await history()).desktop).toBeNull();
    expect(JSON.stringify(await history())).not.toContain('fixtureOnly');
    expect(stdout).not.toContain('fixtureOnly');
    const auth = z
      .object({ links: z.array(z.object({ secret: z.string() })) })
      .parse(JSON.parse(readFileSync(join(config, 'accounts.json'), 'utf8')) as unknown);
    expect(
      (
        await request.post(api + 'desktop/sync', {
          headers: { ...headers, Authorization: 'Bearer ' + auth.links[0]!.secret },
          data: { type: 'poll' },
        })
      ).status(),
    ).toBe(401);
  } finally {
    cli.kill();
    const watchdog = setTimeout(() => cli.kill('SIGKILL'), 3000);
    await exit;
    clearTimeout(watchdog);
    await fixture.dispose();
    rmSync(home, { force: true, recursive: true });
  }
});
