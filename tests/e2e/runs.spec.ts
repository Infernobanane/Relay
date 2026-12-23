import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { z } from 'zod';
import { channel, feed, project, state, id } from '../../libs/contracts/relay.ts';
import { agentProfile, agentPreview } from '../../libs/contracts/agents.ts';
import { runPlan, receipt, runRecord, type RunPlan } from '../../libs/contracts/runs.ts';
import { Instance, origin } from './instance.ts';

let instance: Instance;
const api = origin + '/api/v1/';
const headers = { Origin: origin };
function post(client: APIRequestContext, path: string, data: unknown, key?: string) {
  return client.post(api + path, {
    data,
    headers: key ? { ...headers, 'Idempotency-Key': key } : headers,
  });
}
async function login(client: APIRequestContext, email: string, password: string) {
  expect(
    (await client.post(origin + '/api/auth/sign-in/email', { data: { email, password }, headers })).ok(),
  ).toBe(true);
}
async function setup(page: Page, workers: number) {
  instance = new Instance();
  await instance.start(workers);
  const lead = page.request;
  const email = 'lead@example.org';
  const password = randomUUID();
  expect(
    (
      await post(lead, 'setup', {
        name: 'Mira',
        email,
        password,
        token: instance.code,
        instance: 'Studio Nord',
      })
    ).ok(),
  ).toBe(true);
  await login(lead, email, password);
  const room = project.parse(await (await post(lead, 'projects', { name: 'Roblox' })).json());
  const base = 'projects/' + room.id;
  const [main] = channel.array().parse(await (await lead.get(api + base + '/channels')).json());
  if (!main) throw new Error('Kanal fehlt');
  const chat = 'channels/' + main.id;
  const agent = agentProfile.parse(
    await (
      await post(lead, base + '/agents', {
        name: 'Atlas',
        instructions: 'Prüfe die Anforderungen.',
        lead: true,
      })
    ).json(),
  );
  const message = async (body: string, extra: object = {}) =>
    z
      .object({ id })
      .parse(
        await (
          await post(lead, chat + '/messages', { clientMessageId: randomUUID(), body, ...extra })
        ).json(),
      ).id;
  await message('Entwirf das Inventar mit 30 Plätzen.', { kind: 'task' });
  const [task] = feed.parse(await (await lead.get(api + chat + '/messages')).json()).entries;
  if (!task) throw new Error('Auftrag fehlt');
  const preview = async (client = lead, sourceIds: string[] = []) =>
    agentPreview.parse(
      await (
        await post(client, chat + '/entries/' + task.id + '/preview', {
          revision: 1,
          profileId: agent.id,
          version: 1,
          sourceIds,
        })
      ).json(),
    ).id;
  const prepare = async (previewId: string, client = lead) =>
    runPlan.parse(await (await post(client, chat + '/runs', { previewId })).json());
  const history = async (client = lead) =>
    runRecord.array().parse(await (await client.get(api + chat + '/runs')).json());
  return {
    lead,
    base,
    chat,
    task,
    agent,
    message,
    preview,
    prepare,
    history,
    owner: { email, password },
  };
}
test.afterEach(() => instance.dispose());

const start = (client: APIRequestContext, plan: RunPlan, previewId: string, key: string, attempt = 1) =>
  post(
    client,
    'runs/' + plan.runId + '/steps/' + plan.stepId + '/start',
    { previewId, planVersion: plan.planVersion, attempt },
    key,
  );
const stop = (client: APIRequestContext, plan: RunPlan, jobId: string) =>
  post(client, 'runs/' + plan.runId + '/stop', { jobId });
async function accepted(response: Awaited<ReturnType<typeof start>>) {
  expect(response.status()).toBe(202);
  return receipt.parse(await response.json()).jobId;
}

test('Zwei Tabs, Rollenwechsel und Wiederanlauf mit zwei konkurrierenden Workern', async ({
  page,
  request,
}) => {
  const { lead, base, chat, task, message, preview, prepare, history, owner } = await setup(page, 0);
  await login(request, owner.email, owner.password);
  const note = await message('Regeln für den Warenkorb');
  const revokedPreview = await preview(request, [note]);
  const revokedPlan = await prepare(revokedPreview, request);
  const revoked = await accepted(await start(request, revokedPlan, revokedPreview, randomUUID()));
  expect((await request.post(origin + '/api/auth/sign-out', { headers, data: {} })).ok()).toBe(true);
  const email = 'developer@example.org';
  const password = randomUUID();
  const link = z
    .object({ url: z.url() })
    .parse(await (await post(lead, base + '/invitations', { email, role: 'developer' })).json());
  expect(
    (
      await post(request, 'invitations/accept', {
        token: new URL(link.url).hash.slice(1),
        name: 'Alex',
        password,
      })
    ).ok(),
  ).toBe(true);
  await login(request, email, password);
  const member = state.parse(await (await request.get(api + 'state')).json()).user;
  if (!member) throw new Error('Mitglied fehlt');

  const [first, second] = await Promise.all([preview(), preview()]);
  const [plan, other] = await Promise.all([prepare(first), prepare(second)]);
  expect(plan).toEqual(other);
  expect((await history()).map((item) => item.jobId)).toEqual([revoked]);
  const key = randomUUID();
  const key2 = randomUUID();
  const [a, b, c] = await Promise.all([
    start(lead, plan, first, key),
    start(lead, plan, first, key),
    start(lead, other, second, key2),
  ]);
  const jobId = await accepted(a);
  expect(await accepted(b)).toBe(jobId);
  expect(await accepted(c)).toBe(jobId);
  expect((await history()).filter((item) => item.runId === plan.runId)).toHaveLength(1);
  expect((await start(lead, plan, second, key)).status()).toBe(409);
  expect((await start(lead, plan, first, key2)).status()).toBe(409);
  expect((await start(lead, plan, first, randomUUID(), 2)).status()).toBe(409);
  expect((await start(request, plan, first, randomUUID())).status()).toBe(404);
  expect((await stop(request, plan, jobId)).status()).toBe(403);
  expect(await history(request)).toEqual([]);
  for (let i = 0; i < 2; i++) {
    expect(receipt.parse(await (await stop(lead, plan, jobId)).json()).state).toBe('cancelled');
  }
  expect(await accepted(await start(lead, plan, first, key))).toBe(jobId);
  expect(await instance.events(jobId)).toEqual(['confirmed', 'stopped_before_dispatch']);

  const retry = await accepted(await start(lead, plan, second, randomUUID(), 2));
  expect(retry).not.toBe(jobId);
  await instance.expireLease(retry, true);
  await instance.expirePreview(second);
  const source = await message('Beachte die Stapelgrenze.');
  const third = await preview(lead, [source]);
  const different = await prepare(third);
  expect((await start(lead, different, first, randomUUID())).status()).toBe(409);
  const parallel = await accepted(await start(lead, different, third, randomUUID()));
  const knowledge = await message('Bestätigte Regel', { kind: 'knowledge' });
  const rule = feed
    .parse(await (await lead.get(api + chat + '/messages')).json())
    .entries.find((item) => item.kind === 'knowledge');
  if (!rule) throw new Error('Wissen fehlt');
  expect(
    (
      await lead.patch(api + chat + '/entries/' + rule.id, {
        headers,
        data: { revision: 1, confirm: true },
      })
    ).ok(),
  ).toBe(true);
  const sourcePreview = await preview(lead, [knowledge]);
  const sourcePlan = await prepare(sourcePreview);
  const changedSource = await accepted(await start(lead, sourcePlan, sourcePreview, randomUUID()));
  await message('Neue Regel', { kind: 'knowledge', entryId: rule.id, revision: 1 });

  const devPreview = await preview(request);
  const devPlan = await prepare(devPreview, request);
  const devJob = await accepted(await start(request, devPlan, devPreview, randomUUID()));
  const manualPreview = await preview(request, [note]);
  const manualPlan = await prepare(manualPreview, request);
  const stoppedByLead = await accepted(await start(request, manualPlan, manualPreview, randomUUID()));
  expect(receipt.parse(await (await stop(lead, manualPlan, stoppedByLead)).json()).state).toBe(
    'cancelled',
  );
  expect(
    (await lead.patch(api + base + '/members/' + member.id, { headers, data: { role: 'guest' } })).ok(),
  ).toBe(true);
  expect((await request.get(api + chat + '/runs')).status()).toBe(403);
  expect((await stop(request, devPlan, devJob)).status()).toBe(403);

  await instance.restart(2);
  await expect
    .poll(async () => (await history()).filter((item) => item.state === 'succeeded').length, {
      timeout: 15000,
    })
    .toBe(2);
  await expect
    .poll(async () => (await history()).filter((item) => item.state === 'blocked').length, {
      timeout: 10000,
    })
    .toBe(3);
  const completed = await history();
  for (const blocked of [devJob, revoked, changedSource]) {
    expect(completed.find((item) => item.jobId === blocked)?.state).toBe('blocked');
    expect(await instance.events(blocked)).not.toContain('local_simulation');
  }
  expect(await instance.events(retry)).toEqual([
    'confirmed',
    'recovered',
    'local_simulation',
    'simulation_completed',
  ]);
  expect(await instance.events(parallel)).toEqual([
    'confirmed',
    'queued',
    'local_simulation',
    'simulation_completed',
  ]);
  expect(completed.find((item) => item.jobId === retry)?.inputCharacters).toBeGreaterThan(0);
  expect((await stop(lead, plan, jobId)).ok()).toBe(true);
  expect((await history()).filter((item) => item.state === 'succeeded')).toHaveLength(2);

  const fresh = await preview();
  const interrupted = await accepted(await start(lead, plan, fresh, randomUUID(), 3));
  await expect
    .poll(async () => (await history()).find((item) => item.jobId === interrupted)?.state)
    .toBe('dispatching');
  // Interrupt a real provider call, then advance only its lease deadline.
  await instance.restart(0);
  await instance.expireLease(interrupted);
  const stale = await accepted(await start(lead, different, third, randomUUID(), 2));
  await message('Neuer Stand mit 40 Plätzen.', { kind: 'task', entryId: task.id, revision: 1 });
  await instance.restart(2);
  await expect
    .poll(async () => (await history()).find((item) => item.jobId === interrupted)?.state)
    .toBe('uncertain');
  await expect
    .poll(async () => (await history()).find((item) => item.jobId === stale)?.state)
    .toBe('blocked');
  expect(await instance.events(stale)).not.toContain('local_simulation');
  expect(await instance.events(interrupted)).toEqual([
    'confirmed',
    'queued',
    'local_simulation',
    'dispatch_lease_expired',
  ]);
  expect((await history()).find((item) => item.jobId === retry)).toEqual(
    completed.find((item) => item.jobId === retry),
  );
});

test('Lauf am Auftrag stoppen, bewusst wiederholen und Ergebnis nach Neuladen öffnen', async ({
  page,
}, info) => {
  const { history, lead, chat } = await setup(page, 2);
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.goto('/');
  const ask = page.getByRole('button', { name: 'Atlas fragen' });
  const dialog = page.getByRole('dialog');
  const card = page.getByRole('region', { name: 'Agentenläufe' });
  await ask.click();
  await dialog.getByRole('button', { name: 'Lauf starten' }).click();
  await expect(card.getByText('Läuft', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Stopp' }).click();
  await expect(card.getByText('Gestoppt', { exact: true })).toBeVisible();
  await ask.click();
  await dialog.getByRole('button', { name: 'Lauf starten' }).click();
  await expect(dialog.getByText(/Versuch 2 starten/)).toBeVisible();
  expect(await history()).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Erneut starten' }).click();
  await expect(card.getByText('Abgeschlossen', { exact: true })).toBeVisible({ timeout: 12000 });
  await page.reload();
  await card.getByText(/Testantwort und Details/).click();
  await expect(card.getByText(/Testantwort von Atlas/)).toBeVisible();
  expect((await history()).map((item) => item.state)).toEqual(['succeeded', 'cancelled']);
  expect(feed.parse(await (await lead.get(api + chat + '/messages')).json()).messages).toHaveLength(1);
  await page.screenshot({ path: info.outputPath('lauf.png') });
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  for (const width of [320, 768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('lauf-mobil.png') });
});
