import { mcpStatus, toolSource } from '../../libs/contracts/mcp.ts';
import { githubStatus } from '../../libs/contracts/github.ts';
import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { z } from 'zod';
import { channel, feed, project, state, id } from '../../libs/contracts/relay.ts';
import { agentProfile, agentPreview } from '../../libs/contracts/agents.ts';
import { runPlan, receipt, runRecord, type RunPlan } from '../../libs/contracts/runs.ts';
import { Instance, origin, payload } from './instance.ts';
import { planData, knowledgeHits } from '../../libs/contracts/plans.ts';
import { usage, units } from '../../libs/contracts/billing.ts';

let instance: Instance;
const api = origin + '/api/v1/';
const headers = { Origin: origin };
async function post(client: APIRequestContext, path: string, data: unknown, key?: string) {
  return client.post(api + path, {
    data: await payload(client, path, data),
    headers: key ? { ...headers, 'Idempotency-Key': key } : headers,
  });
}
async function login(client: APIRequestContext, email: string, password: string) {
  expect(
    (
      await client.post(origin + '/api/auth/sign-in/email', {
        data: await payload(client, 'auth/sign-in/email', { email, password }),
        headers,
      })
    ).ok(),
  ).toBe(true);
}
async function setup(
  page: Page,
  workers: number,
  agentName = 'Atlas',
  mockOpenAI = '',
  mockGithub = false,
  mcpDemo = false,
  mockModel = false,
) {
  instance = new Instance();
  instance.mockOpenAI = mockOpenAI;
  instance.mockGithub = mockGithub;
  instance.mcpDemo = mcpDemo;
  instance.mockModel = mockModel;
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
        name: agentName,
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
    { previewId, planVersion: plan.planVersion, attempt, publishToChannel: true },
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
  const usageUrl = api + base + '/usage?book=simulation&channelId=' + chat.split('/')[1];
  const limited = usage.parse(await (await request.get(usageUrl)).json());
  expect(limited).toMatchObject({ project: null, instance: null, calls: [], providers: [] });
  expect(limited.tasks[0]?.balance).toBeNull();
  expect(
    (
      await request.patch(api + base + '/budgets', {
        headers,
        data: {
          scope: 'project',
          month: limited.current,
          book: 'simulation',
          limit: '100',
          perCall: null,
        },
      })
    ).status(),
  ).toBe(403);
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
  expect((await request.get(usageUrl)).status()).toBe(403);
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
    'channel_message',
  ]);
  expect(await instance.events(parallel)).toEqual([
    'confirmed',
    'queued',
    'local_simulation',
    'simulation_completed',
    'channel_message',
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
  const messages = feed.parse(await (await lead.get(api + chat + '/messages')).json()).messages;
  expect(messages.flatMap((m) => (m.agent ? [m.agent.jobId] : [])).sort()).toEqual(
    [parallel, retry].sort(),
  );
  expect(messages.map((m) => m.position)).toEqual(messages.map((_, i) => i + 1));
});

test('Lauf am Auftrag stoppen, bewusst wiederholen und Ergebnis nach Neuladen öffnen', async ({
  page,
  browser,
}, info) => {
  const { history, lead, chat, base, task, message, agent } = await setup(page, 2);
  const guest = await browser.newPage({ baseURL: origin, viewport: { width: 1440, height: 940 } });
  const email = 'guest@example.org';
  const password = randomUUID();
  const invitation = z
    .object({ url: z.url() })
    .parse(await (await post(lead, base + '/invitations', { email, role: 'guest' })).json());
  expect(
    (
      await post(guest.request, 'invitations/accept', {
        name: 'Alex',
        password,
        token: new URL(invitation.url).hash.slice(1),
      })
    ).ok(),
  ).toBe(true);
  await login(guest.request, email, password);
  const source = await message('Gleiche Gegenstände stapeln.');
  await guest.goto('/');
  await expect(guest.getByText('Live verbunden')).toBeVisible();
  await expect(guest.getByText('Als Gast kannst du Beiträge lesen.')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1140 });
  await page.goto('/');
  const ask = page.getByRole('button', { name: 'Atlas fragen' });
  const dialog = page.getByRole('dialog');
  const card = page.getByRole('region', { name: 'Agentenläufe' });
  const select = async () => {
    await ask.click();
    await expect(dialog.getByText(/auch mit Gästen/)).toBeVisible();
    await dialog.locator('summary').click();
    await dialog.getByRole('checkbox', { name: /Gleiche Gegenstände/ }).check();
    await dialog.locator('summary').click();
  };
  await select();
  await dialog.getByRole('button', { name: 'Lauf starten' }).click();
  await expect(card.getByText('Läuft', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Stopp' }).click();
  await expect(card.getByText('Gestoppt', { exact: true })).toBeVisible();
  await select();
  await dialog.getByRole('button', { name: 'Lauf starten' }).click();
  await expect(dialog.getByText(/Versuch 2 starten/)).toBeVisible();
  expect(await history()).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Erneut starten' }).click();
  await expect(card.getByText('Abgeschlossen', { exact: true })).toBeVisible({ timeout: 12000 });
  const reply = (view: Page) => view.getByRole('article').filter({ hasText: 'Agent · Simulation' });
  for (const view of [page, guest]) {
    await expect(reply(view)).toHaveCount(1);
    await expect(reply(view).getByText(/Testantwort von Atlas/)).toBeVisible();
  }
  await expect(guest.getByRole('region', { name: 'Agentenläufe' })).toHaveCount(0);
  expect((await guest.request.get(api + chat + '/runs')).status()).toBe(403);
  const loaded = feed.parse(await (await guest.request.get(api + chat + '/messages')).json()).messages;
  expect(loaded.map((m) => m.origin)).toEqual(['human', 'human', 'agent']);
  const [success, stopped] = await history();
  expect(stopped?.messageId).toBeNull();
  expect(success?.messageId).toBe(loaded[2]?.id);
  expect(loaded[2]?.agent).toEqual({
    jobId: success?.jobId,
    profileId: agent.id,
    model: 'relay-test-v1',
    entryId: task.id,
    taskMessageId: loaded[0]?.id,
    version: 1,
    revision: 1,
    sourceIds: [source],
    inputCharacters: success?.inputCharacters,
  });
  expect(loaded[2]?.author).toBe('Atlas');
  const tail = feed.parse(await (await guest.request.get(api + chat + '/messages?after=2')).json());
  expect(tail.messages).toEqual(loaded.slice(2));
  await instance.restart();
  for (const view of [page, guest]) {
    await expect(view.getByText('Live verbunden')).toBeVisible({ timeout: 15000 });
    await expect(reply(view)).toHaveCount(1);
  }
  expect(await history()).toEqual([success, stopped]);
  // Only the lead can see this channel, even though its agent is shared by the project.
  const internal = channel.parse(
    await (
      await post(lead, base + '/channels', {
        name: 'Intern',
        private: true,
        members: [],
      })
    ).json(),
  );
  const hidden = 'channels/' + internal.id;
  expect(
    (
      await post(lead, hidden + '/messages', {
        clientMessageId: randomUUID(),
        body: 'Interner Auftrag',
        kind: 'task',
      })
    ).ok(),
  ).toBe(true);
  const [privateTask] = feed.parse(await (await lead.get(api + hidden + '/messages')).json()).entries;
  if (!privateTask) throw new Error('Interner Auftrag fehlt');
  const privatePreview = agentPreview.parse(
    await (
      await post(lead, hidden + '/entries/' + privateTask.id + '/preview', {
        profileId: agent.id,
        version: 1,
        revision: 1,
        sourceIds: [],
      })
    ).json(),
  );
  const internalPlan = runPlan.parse(
    await (await post(lead, hidden + '/runs', { previewId: privatePreview.id })).json(),
  );
  const privateId = await accepted(await start(lead, internalPlan, privatePreview.id, randomUUID()));
  await expect
    .poll(
      async () =>
        feed.parse(await (await lead.get(api + hidden + '/messages')).json()).messages[1]?.agent?.jobId,
      { timeout: 10000 },
    )
    .toBe(privateId);
  expect((await guest.request.get(api + hidden + '/messages')).status()).toBe(404);
  expect(feed.parse(await (await guest.request.get(api + chat + '/messages')).json()).messages).toEqual(
    loaded,
  );
  await expect(reply(guest)).toHaveCount(1);
  await guest.close();
  await page.reload();
  await expect(reply(page)).toHaveCount(1);
  await card.getByRole('button', { name: 'Zur Antwort im Chat' }).click();
  await expect(reply(page)).toBeFocused();
  await reply(page)
    .getByRole('button', { name: /Auftrag · Revision 1/ })
    .click();
  await expect(page.getByRole('article').filter({ has: card })).toBeFocused();
  await reply(page).locator('summary').click();
  await expect(reply(page).getByText(success?.jobId ?? 'fehlt')).toBeVisible();
  await reply(page)
    .getByRole('button', { name: /Quelle 1/ })
    .click();
  await expect(page.locator('#m-' + source)).toBeFocused();
  await reply(page).locator('summary').focus();
  expect((await history()).map((item) => item.state)).toEqual(['succeeded', 'cancelled']);
  await reply(page).scrollIntoViewIfNeeded();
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
  await reply(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('lauf-mobil.png') });
  await message('Jetzt mit 40 Plätzen.', { kind: 'task', entryId: task.id, revision: 1 });
  await expect(reply(page).getByText('Veraltet · Aktuell ist Revision 2')).toBeVisible();
  await expect(reply(page)).toHaveCount(1);
  await page.setViewportSize({ width: 1440, height: 1140 });
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('link', { name: /^Ansicht / }).click();
  await page.getByRole('button', { name: 'Frost aktivieren' }).click();
  await page.getByRole('link', { name: 'Zurück zum Projekt' }).click();
  await expect(reply(page).getByText('Veraltet · Aktuell ist Revision 2')).toBeVisible();
  await reply(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('lauf-frost.png') });
  const light = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(light.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
});

test('Späte Antwort bleibt bei der alten Revision und kann keine Aktion auslösen', async ({ page }) => {
  const name = '@Nova /auftrag <b>Test</b>';
  const { lead, chat, task, agent, message, preview, prepare, history, base } = await setup(
    page,
    2,
    name,
  );
  const read = async () => feed.parse(await (await lead.get(api + chat + '/messages')).json());
  const previewId = await preview();
  const plan = await prepare(previewId);
  const key = randomUUID();
  const jobId = await accepted(await start(lead, plan, previewId, key));
  await expect.poll(async () => (await history())[0]?.state).toBe('dispatching');
  await message('Jetzt mit 40 Plätzen.', { kind: 'task', entryId: task.id, revision: 1 });
  await expect.poll(async () => (await history())[0]?.state).toBe('succeeded');
  expect(await accepted(await start(lead, plan, previewId, key))).toBe(jobId);
  const after = await read();
  expect(after.entries).toHaveLength(1);
  expect(after.entries[0]).toMatchObject({ revision: 2, done: false, assigneeId: null });
  expect(after.messages).toHaveLength(3);
  const reply = after.messages[2];
  if (!reply?.agent) throw new Error('Antwort fehlt');
  expect(reply).toMatchObject({
    author: name,
    kind: null,
    entryId: null,
    revision: null,
    agent: { jobId, entryId: task.id, revision: 1, taskMessageId: after.messages[0]?.id },
  });
  expect(reply.body).toContain(name);
  expect(await history()).toHaveLength(1);
  expect(
    (
      await post(lead, chat + '/messages', {
        clientMessageId: randomUUID(),
        body: 'Fremder Beitrag',
        origin: 'agent',
        jobId,
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await post(lead, chat + '/entries/' + task.id + '/preview', {
        profileId: agent.id,
        revision: 2,
        version: 1,
        sourceIds: [reply.id],
      })
    ).status(),
  ).toBe(404);
  expect(
    (
      await lead.patch(api + base + '/agents/' + agent.id, {
        headers,
        data: {
          name: 'Anderes Profil',
          instructions: 'Neuer Text',
          active: true,
          lead: true,
          version: 1,
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/');
  const article = page.getByRole('article').filter({ hasText: 'Agent · Simulation' });
  await expect(article.getByText('Veraltet · Aktuell ist Revision 2')).toBeVisible();
  await expect(article.getByText(name, { exact: true })).toBeVisible();
  await expect(article.locator('p')).toHaveText(reply.body);
  await expect(article.locator('b')).toHaveCount(0);
  expect(await read()).toEqual(after);
});

test('Alte Startanfragen bleiben privat, Widerruf während des Aufrufs verwirft die Antwort', async ({
  page,
  request,
}) => {
  const { lead, owner, chat, preview, prepare, history, message } = await setup(page, 2);
  const previewId = await preview();
  const plan = await prepare(previewId);
  const key = randomUUID();
  const legacy = await accepted(
    await post(
      lead,
      'runs/' + plan.runId + '/steps/' + plan.stepId + '/start',
      { previewId, attempt: 1, planVersion: plan.planVersion },
      key,
    ),
  );
  for (const token of [key, randomUUID()]) {
    expect((await start(lead, plan, previewId, token)).status()).toBe(409);
  }
  await login(request, owner.email, owner.password);
  const note = await message('Zusatzquelle');
  const selection = await preview(request, [note]);
  const next = await prepare(selection, request);
  const jobId = await accepted(await start(request, next, selection, randomUUID()));
  const find = async (id: string) => (await history()).find((job) => job.jobId === id);
  await expect.poll(async () => (await find(jobId))?.state).toBe('dispatching');
  expect((await request.post(origin + '/api/auth/sign-out', { headers, data: {} })).ok()).toBe(true);
  await expect.poll(async () => (await find(jobId))?.state).toBe('blocked');
  expect(await find(jobId)).toMatchObject({
    messageId: null,
    result: null,
    withheld: true,
    sourceIds: [],
  });
  expect((await find(jobId))?.inputCharacters).toBeGreaterThan(0);
  expect(await instance.events(jobId)).toEqual([
    'confirmed',
    'queued',
    'local_simulation',
    'publication_revoked',
  ]);
  await expect.poll(async () => (await find(legacy))?.state).toBe('succeeded');
  expect((await find(legacy))?.messageId).toBeNull();
  expect((await find(legacy))?.result).toContain('Testantwort');
  const visible = feed.parse(await (await lead.get(api + chat + '/messages')).json());
  expect(visible.messages.map((m) => m.origin)).toEqual(['human', 'human']);
});

async function billingSetup(page: Page) {
  const room = await setup(page, 0);
  const { lead, base, chat, task } = room;
  const month = new Date().toISOString().slice(0, 7);
  const edit = (path: string, data: object) => lead.patch(api + path, { headers, data });
  const price = () =>
    edit('billing/simulation', {
      inputRate: '2',
      outputRate: '8',
      validUntil: new Date(Date.now() + 86400000).toISOString(),
    });
  const budget = (scope: string, limit: string, perCall: string | null = null) =>
    edit(base + '/budgets', {
      book: 'simulation',
      scope,
      limit,
      month,
      perCall,
      entryId: scope === 'task' ? task.id : undefined,
    });
  const report = async (period = month) =>
    usage.parse(
      await (
        await lead.get(
          api + base + '/usage?book=simulation&month=' + period + '&channelId=' + chat.split('/')[1],
        )
      ).json(),
    );
  return { ...room, price, budget, report, edit };
}

test('Budgets · Zwei Reservierungen konkurrieren um 0,05 USD, nur eine startet', async ({
  page,
}, info) => {
  const { lead, price, budget, report, preview, prepare, message, history, edit } =
    await billingSetup(page);
  const old = await preview();
  const prior = await prepare(old);
  expect((await price()).ok()).toBe(true);
  expect((await start(lead, prior, old, randomUUID())).status()).toBe(409);
  const source = await message('Testquelle');
  const first = await preview();
  const second = await preview(lead, [source]);
  const [a, b] = await Promise.all([prepare(first), prepare(second)]);
  expect((await start(lead, a, first, randomUUID())).status()).toBe(422);
  expect(await history()).toEqual([]);
  expect((await budget('instance', '10')).ok()).toBe(true);
  expect((await budget('project', '1')).ok()).toBe(true);
  expect((await budget('task', '0.5', '0.030')).ok()).toBe(true);
  expect((await start(lead, a, first, randomUUID())).status()).toBe(422);
  expect((await budget('task', '0.5', '0.04')).ok()).toBe(true);
  await instance.seedSpend('0.950');
  const requests = await Promise.all([
    start(lead, a, first, randomUUID()),
    start(lead, b, second, randomUUID()),
  ]);
  expect(requests.map((r) => r.status()).sort()).toEqual([202, 422]);
  const before = await report();
  expect(before.project?.available).toBe('0.018');
  expect(units(before.project!.reserved)).toBe(units('0.032'));
  expect(before.calls).toHaveLength(1);
  expect(before.project?.warning).toBe(true);
  expect(await history()).toHaveLength(1);
  await instance.restart(2);
  await expect.poll(async () => (await report()).project?.available, { timeout: 10000 }).toBe('0.03');
  const after = await report();
  expect(units(after.project!.spent)).toBe(units('0.970'));
  expect(units(after.instance!.reserved)).toBe(0n);
  expect(after.tasks[0]?.own).toBe('0.02');
  expect(after.calls[0]).toMatchObject({ inputTokens: 6000, outputTokens: 1000, state: 'settled' });
  const surcharge = {
    kind: 'surcharge',
    jobId: after.calls[0]?.jobId,
    requestId: randomUUID(),
    amount: '0.015',
    reason: 'Rechnungsabgleich',
  };
  const results = await Promise.all([
    post(lead, 'billing/reconcile', surcharge),
    post(lead, 'billing/reconcile', surcharge),
  ]);
  expect(results.every((r) => r.ok())).toBe(true);
  const paused = await report();
  expect(paused.project?.available).toBe('0.015');
  expect(paused.paused).toBe(true);
  expect((await post(lead, 'billing/reconcile', { ...surcharge, amount: '1' })).status()).toBe(409);
  expect((await edit('billing/resume', { book: 'simulation', confirm: true })).ok()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('link', { name: 'Kosten & Budgets' }).click();
  await expect(page.getByText('0,015 USD', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Projekt Roblox bearbeiten' }).click();
  const monthlyLimit = page.getByRole('dialog').getByRole('textbox', { name: 'Monatslimit' });
  await expect(monthlyLimit).toHaveValue('1,00');
  await monthlyLimit.fill('1,2');
  await expect(monthlyLimit).toHaveValue('1,2');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('0,215 USD', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('budgets.png') });
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  for (const width of [320, 768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.screenshot({ path: info.outputPath('budgets-mobil.png') });
});

test('Budgets · Stopp, Tarifablauf, ungeklärte Kosten und Monatswechsel', async ({ page }) => {
  const { lead, price, budget, report, preview, prepare, history } = await billingSetup(page);
  await price();
  await budget('instance', '1');
  await budget('project', '1');
  const draft = await preview();
  const plan = await prepare(draft);
  const cancelled = await accepted(await start(lead, plan, draft, randomUUID()));
  await stop(lead, plan, cancelled);
  expect((await report()).project?.available).toBe('1.00');
  const expired = await accepted(await start(lead, plan, draft, randomUUID(), 2));
  await instance.expirePrice();
  expect((await report()).price).toBeNull();
  await instance.restart(2);
  await expect.poll(async () => (await history())[0]?.state).toBe('blocked');
  expect(await instance.events(expired)).toContain('PRICE_UNKNOWN');
  expect((await report()).project?.available).toBe('1.00');
  await price();
  const fresh = await preview();
  const interrupted = await accepted(await start(lead, plan, fresh, randomUUID(), 3));
  await expect.poll(async () => (await history())[0]?.state).toBe('dispatching');
  await instance.restart(0);
  await instance.expireLease(interrupted);
  await instance.moveBillingMonth('2020-03');
  await instance.restart(2);
  await expect.poll(async () => (await report('2020-03')).calls[0]?.state).toBe('unknown');
  expect((await report('2020-03')).project?.available).toBe('0.968');
  expect((await report()).calls).toHaveLength(0);
  const resolve = {
    kind: 'resolve',
    requestId: randomUUID(),
    jobId: interrupted,
    amount: '0.02',
    reason: 'Späte Anbieterrechnung',
  };
  expect((await post(lead, 'billing/reconcile', resolve)).ok()).toBe(true);
  expect((await post(lead, 'billing/reconcile', { ...resolve, requestId: randomUUID() })).status()).toBe(
    409,
  );
  expect((await report('2020-03')).project?.available).toBe('0.98');
  expect(units((await report()).project!.spent)).toBe(0n);
});

test('OpenAI · Schlüsselbezogene Modellwahl, eigene Tarife und Profilversionen', async ({ page }) => {
  const { lead, base, chat, task, agent } = await setup(page, 0, 'Atlas', 'only-an-e2e-fixture');
  const edit = (path: string, data: unknown) => lead.patch(api + path, { data, headers });
  const price = {
    validUntil: new Date(Date.now() + 86400000).toISOString(),
    inputRate: '2',
    cachedRate: '1',
    outputRate: '8',
  };
  const path = 'billing/providers/openai';
  const openaiModel = 'gpt-fixture';
  expect((await edit(path, { ...price, openaiModel })).status()).toBe(400);
  expect((await edit(path, price)).ok()).toBe(true);
  expect((await edit(base + '/openai', { enabled: true })).ok()).toBe(true);
  await page.goto('/settings/billing?provider=openai');
  await page.getByRole('button', { name: 'Modelle abrufen' }).click();
  await page.getByRole('combobox', { name: 'Modell für den Tarif' }).click();
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(2);
  await page.getByRole('option', { name: openaiModel }).click();
  await expect(page.getByText(/Kein aktiver Modelltarif/).first()).toBeVisible();
  expect((await edit(path, { ...price, openaiModel: 'gpt-unknown' })).status()).toBe(400);
  expect((await edit('billing/providers/gemini', { ...price, openaiModel })).status()).toBe(400);
  expect((await edit(path, { ...price, openaiModel, outputRate: '12' })).ok()).toBe(true);
  await page.getByRole('button', { name: /Atlas Simulation .*bearbeiten/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('option[value="openai"]')).toBeEnabled();
  await dialog.getByRole('combobox', { name: 'Modell', exact: true }).selectOption('openai');
  await dialog.getByRole('combobox', { name: 'OpenAI-Modell' }).click();
  await dialog.getByRole('option', { name: openaiModel }).click();
  await dialog.getByRole('button', { name: 'Änderungen speichern' }).click();
  await expect(dialog).toHaveCount(0);
  const draft = agentPreview.parse(
    await (
      await post(lead, chat + '/entries/' + task.id + '/preview', {
        profileId: agent.id,
        version: 2,
        sourceIds: [],
        revision: 1,
      })
    ).json(),
  );
  expect(draft.profile.connection.model).toBe(openaiModel);
  expect(draft.quote.model).toBe(openaiModel);
  expect(units(draft.quote.outputRate)).toBe(units('12'));
  const original = usage.parse(
    await (await lead.get(api + base + '/usage?book=live&channelId=' + chat.split('/')[1])).json(),
  );
  expect(original.price?.model).toBe('gpt-4.1-mini-2025-04-14');
  expect(units(original.price!.outputRate)).toBe(units('8'));
  instance.mockOpenAI = 'new-e2e-fixture';
  await instance.restart(0);
  expect((await edit(path, { ...price, openaiModel })).status()).toBe(400);
});

test('OpenAI · Freigabe, 0 USD, bewusster Versand, Abrechnung und Schlüsselwechsel', async ({
  page,
}, info) => {
  const { lead, base, chat, task, agent, message, prepare, history } = await setup(
    page,
    0,
    'Atlas',
    'only-an-e2e-fixture',
  );
  const edit = (path: string, data: unknown) => lead.patch(api + path, { data, headers });
  const profile = {
    version: 1,
    active: true,
    name: agent.name,
    instructions: agent.instructions,
    lead: true,
    provider: 'openai',
  };
  page.setDefaultTimeout(15000);
  const path = base + '/openai';
  const report = async () =>
    usage.parse(
      await (await lead.get(api + base + '/usage?book=live&channelId=' + chat.split('/')[1])).json(),
    );
  const status = await (await lead.get(api + path)).text();
  expect(status).not.toContain(instance.mockOpenAI);
  expect((await edit(base + '/agents/' + agent.id, profile)).status()).toBe(403);
  expect((await edit(path, { enabled: true })).status()).toBe(400);
  const prices = {
    validUntil: new Date(Date.now() + 86400000).toISOString(),
    inputRate: '2',
    cachedRate: '1',
    outputRate: '8',
  };
  expect((await edit('billing/openai', { ...prices, cachedRate: '3' })).status()).toBe(400);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('link', { name: 'Kosten & Budgets' }).click();
  await page.getByRole('combobox', { name: 'Abrechnung' }).selectOption('live');
  await page.getByRole('button', { name: 'OpenAI-Tarif festlegen' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Eingabepreis', { exact: true }).fill('2');
  await dialog.getByLabel('Eingabepreis für Cache-Treffer').fill('1');
  await dialog.getByLabel('Ausgabepreis').fill('8');
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Projekt freigegeben', { exact: true })).toBeVisible();
  expect((await report()).instance?.available).toBe('0.00');
  expect((await report()).project?.available).toBe('0.00');
  await page.screenshot({ path: info.outputPath('openai-budget.png') });
  await page.getByRole('button', { name: /Atlas Simulation .*bearbeiten/ }).click();
  await expect(dialog.locator('option[value="openai"]')).toBeEnabled();
  await dialog.getByRole('combobox', { name: 'Modell' }).selectOption('openai');
  await dialog.getByRole('button', { name: 'Änderungen speichern' }).click();
  await expect(dialog).toHaveCount(0);
  const source = await message('Gleiche Gegenstände stapeln.');
  await message('Dieser Beitrag ist privat und bleibt im Kanal.');
  const draftPath = chat + '/entries/' + task.id + '/preview';
  const preview = async () =>
    agentPreview.parse(
      await (
        await post(lead, draftPath, {
          profileId: agent.id,
          version: 2,
          sourceIds: [source],
          revision: 1,
        })
      ).json(),
    );
  const draft = await preview();
  const plan = await prepare(draft.id);
  const send = (previewId: string, attempt = 1) =>
    post(
      lead,
      'runs/' + plan.runId + '/steps/' + plan.stepId + '/start',
      { planVersion: plan.planVersion, previewId, attempt, confirmOpenAI: true, publishToChannel: true },
      randomUUID(),
    );
  expect((await post(lead, draftPath + '/' + draft.id + '/simulate', {})).status()).toBe(403);
  expect((await start(lead, plan, draft.id, randomUUID())).status()).toBe(403);
  expect((await send(draft.id)).status()).toBe(422);
  expect(await history()).toEqual([]);
  for (const scope of ['instance', 'project']) {
    expect(
      (
        await edit(base + '/budgets', {
          month: new Date().toISOString().slice(0, 7),
          book: 'live',
          scope,
          limit: '1',
          perCall: '0.02',
        })
      ).ok(),
    ).toBe(true);
  }
  for (const enabled of [false, true]) expect((await edit(path, { enabled })).ok()).toBe(true);
  expect((await send(draft.id)).status()).toBe(409);
  await page.goto('/');
  await page.getByRole('button', { name: 'Atlas fragen' }).click();
  const confirmation = dialog.getByRole('checkbox', { name: /Ich bestätige den Versand/ });
  const submit = dialog.getByRole('button', { name: 'Mit OpenAI starten' });
  await expect(submit).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Simulation testen' })).toHaveCount(0);
  await confirmation.check();
  await dialog.locator('summary').click();
  await dialog.getByRole('checkbox', { name: /Gleiche Gegenstände/ }).check();
  await dialog.locator('summary').click();
  await expect(confirmation).not.toBeChecked();
  await expect(submit).toBeDisabled();
  await confirmation.check();
  await expect(submit).toBeEnabled();
  await page.screenshot({ path: info.outputPath('openai.png') });
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await submit.click();
  await expect(dialog).toHaveCount(0);
  expect((await history())[0]?.state).toBe('queued');
  await instance.restart(1);
  await expect.poll(async () => (await history())[0]?.state).toBe('succeeded');
  const usageReport = await report();
  expect(usageReport.calls).toHaveLength(1);
  expect(usageReport.calls[0]).toMatchObject({
    providerId: 'resp_test',
    state: 'settled',
    inputTokens: 100,
    cachedTokens: 40,
    outputTokens: 20,
  });
  expect(units(usageReport.project?.spent ?? '0')).toBe(units('0.00032'));
  await page.reload();
  await expect(page.getByRole('article').filter({ hasText: 'Agent · OpenAI' })).toContainText(
    'Fasse gleiche Gegenstände',
  );
  const proposed = agentPreview.parse(
    await (
      await post(lead, draftPath, {
        profileId: agent.id,
        version: 2,
        sourceIds: [],
        revision: 1,
        propose: true,
      })
    ).json(),
  );
  const planning = await prepare(proposed.id);
  expect((await start(lead, planning, proposed.id, randomUUID())).status()).toBe(403);
  const invalid = await accepted(
    await post(
      lead,
      'runs/' + planning.runId + '/steps/' + planning.stepId + '/start',
      {
        planVersion: planning.planVersion,
        previewId: proposed.id,
        attempt: 1,
        confirmOpenAI: true,
        publishToChannel: true,
      },
      randomUUID(),
    ),
  );
  await expect
    .poll(async () => (await history()).find((h) => h.jobId === invalid)?.state)
    .toBe('failed');
  expect(await instance.events(invalid)).toContain('invalid_plan');
  expect((await history()).find((h) => h.jobId === invalid)).toMatchObject({
    messageId: null,
    result: null,
    billing: { state: 'settled' },
  });
  expect(units((await report()).project?.spent ?? '0')).toBe(units('0.00064'));
  await instance.restart(0);
  const rotated = await accepted(await send((await preview()).id, 2));
  instance.mockOpenAI = 'new-e2e-fixture';
  await instance.restart(1);
  await expect.poll(async () => (await history())[0]?.state).toBe('blocked');
  expect(await instance.events(rotated)).toContain('PRICE_UNKNOWN');
  expect((await report()).price).toBeNull();
  expect((await report()).calls[0]?.state).toBe('released');
});

test('Modellvergleich · getrennte Freigaben, gemeinsames Budget, persönliche Bewertung', async ({
  page,
  request,
}, info) => {
  page.setDefaultTimeout(15000);
  const { lead, base, chat, task, agent, message, prepare, history } = await setup(
    page,
    2,
    'Atlas',
    'only-an-e2e-fixture',
  );
  const edit = (path: string, data: unknown) => lead.patch(api + path, { data, headers });
  const entry = chat + '/entries/' + task.id;
  const report = async (provider: string) =>
    usage.parse(
      await (
        await lead.get(
          api + base + '/usage?book=live&channelId=' + chat.split('/')[1] + '&provider=' + provider,
        )
      ).json(),
    );
  const source = await message('Gleiche Gegenstände stapeln.');
  const prices = {
    validUntil: new Date(Date.now() + 86400000).toISOString(),
    inputRate: '2',
    cachedRate: '1',
    outputRate: '8',
  };
  const saved = new Map<string, string>();
  const profiles = new Map<string, typeof agent>();
  const names = { openai: 'Atlas', anthropic: 'Nova', gemini: 'Iris' };
  for (const key of ['openai', 'anthropic', 'gemini'] as const) {
    expect((await post(lead, 'integrations/test/' + key, {})).ok()).toBe(true);
    const path = base + '/providers/' + key;
    const profile = {
      provider: key,
      name: names[key],
      instructions: agent.instructions,
      lead: key === 'openai',
    };
    expect((await post(lead, base + '/agents', profile)).status()).toBe(403);
    expect((await edit(path, { enabled: true })).status()).toBe(400);
    expect(
      (
        await edit('billing/providers/' + key, {
          ...prices,
          inputRate: key === 'gemini' ? '4' : key === 'anthropic' ? '3' : '2',
        })
      ).ok(),
    ).toBe(true);
    expect((await edit(path, { enabled: true })).ok()).toBe(true);
    const res =
      key === 'openai'
        ? await edit(base + '/agents/' + agent.id, { ...profile, version: 1, active: true })
        : await post(lead, base + '/agents', profile);
    const profileData = agentProfile.parse(await res.json());
    profiles.set(key, profileData);
    const input = agentPreview.parse(
      await (
        await post(lead, entry + '/preview', {
          revision: 1,
          profileId: profileData.id,
          version: profileData.version,
          sourceIds: [source],
        })
      ).json(),
    );
    expect(input.quote.provider).toBe(key);
    saved.set(key, input.id);
  }
  expect((await edit('billing/providers/other', prices)).status()).toBe(400);
  const previewId = saved.get('anthropic')!;
  const plan = await prepare(previewId);
  const send = (confirmProvider: string) =>
    post(
      lead,
      'runs/' + plan.runId + '/steps/' + plan.stepId + '/start',
      { previewId, attempt: 1, planVersion: plan.planVersion, publishToChannel: true, confirmProvider },
      randomUUID(),
    );
  expect((await send('openai')).status()).toBe(403);
  expect((await send('anthropic')).status()).toBe(422);
  expect(await history()).toEqual([]);
  for (const scope of ['instance', 'project']) {
    expect(
      (
        await edit(base + '/budgets', {
          month: new Date().toISOString().slice(0, 7),
          book: 'live',
          scope,
          limit: '1',
          perCall: '0.03',
        })
      ).ok(),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('link', { name: 'Kosten & Budgets' }).click();
  await page.getByRole('combobox', { name: 'Abrechnung' }).selectOption('live');
  const select = page.getByRole('combobox', { name: 'Anbieter für Tarif und Freigabe' });
  for (const key of ['anthropic', 'gemini', 'openai']) {
    await select.selectOption(key);
    await expect(page.getByText('Projekt freigegeben', { exact: true })).toBeVisible();
    await expect(
      page.locator('strong').filter({ hasText: profiles.get(key)!.connection.model }),
    ).toBeVisible();
  }
  await page.goto('/');
  for (const [key, name] of [
    ['openai', 'OpenAI'],
    ['anthropic', 'Anthropic'],
    ['gemini', 'Google Gemini'],
  ] as const) {
    await page.getByRole('button', { name: 'Atlas fragen' }).click();
    const modal = page.getByRole('dialog', { name: 'Auftrag prüfen' });
    await modal.getByRole('combobox', { name: 'Agent' }).selectOption(profiles.get(key)!.id);
    await modal.locator('summary').click();
    await modal.getByRole('checkbox', { name: /Gleiche Gegenstände/ }).check();
    await modal.locator('summary').click();
    const startButton = modal.getByRole('button', { name: 'Mit ' + name + ' starten' });
    await expect(startButton).toBeDisabled();
    await modal
      .getByRole('checkbox', { name: new RegExp('Versand der angezeigten Texte an ' + name) })
      .check();
    await startButton.click();
    await expect(modal).toHaveCount(0);
    await expect(page.getByRole('article').filter({ hasText: 'Agent · ' + name })).toHaveCount(1, {
      timeout: 15000,
    });
  }
  const records = await history();
  expect(records).toHaveLength(3);
  expect(
    records.every(
      (r) =>
        r.state === 'succeeded' &&
        r.comparisonId &&
        r.comparisonId === records[0]?.comparisonId &&
        r.durationMs !== null,
    ),
  ).toBe(true);
  const reportData = await report('gemini');
  expect(reportData.providers).toHaveLength(3);
  expect(units(reportData.project!.spent)).toBe(units('0.00114'));
  expect(
    reportData.calls.every(
      (c) => c.inputTokens === 100 && c.cachedTokens === 40 && c.outputTokens === 20,
    ),
  ).toBe(true);
  const open = page.getByRole('button', { name: /Antworten vergleichen/ });
  await open.click();
  const comparison = page.getByRole('dialog', { name: 'Modellvergleich' });
  await expect(comparison.getByRole('region')).toHaveCount(3);
  await comparison.locator('summary').click();
  await expect(comparison.getByText('Gleiche Gegenstände stapeln.', { exact: true })).toBeVisible();
  const nova = comparison.getByRole('region', { name: 'Anthropic' });
  await nova.getByLabel('Qualität').selectOption({ label: '4 · Gut' });
  const save = nova.getByRole('button', { name: 'Bewertung speichern' });
  await expect(save).toBeDisabled();
  await nova.getByLabel('Durch Quellen belegt').selectOption('partial');
  await save.click();
  await expect(nova.getByText('Bewertung gespeichert')).toBeVisible();
  const rated = (await history()).find((h) => h.profileName === 'Nova');
  expect(rated?.review).toEqual({ quality: 4, evidence: 'partial' });
  const reviewPath = chat + '/runs/' + rated?.jobId + '/review';
  expect((await edit(reviewPath, { quality: 6, evidence: 'supported' })).status()).toBe(400);
  expect((await edit(reviewPath, { quality: 5, evidence: 'none' })).status()).toBe(400);
  const email = 'viewer@example.org',
    password = randomUUID();
  const invitation = z
    .object({ url: z.url() })
    .parse(await (await post(lead, base + '/invitations', { email, role: 'developer' })).json());
  expect(
    (
      await post(request, 'invitations/accept', {
        token: new URL(invitation.url).hash.slice(1),
        name: 'Lea',
        password,
      })
    ).ok(),
  ).toBe(true);
  await login(request, email, password);
  expect(
    (
      await request.patch(api + reviewPath, { headers, data: { quality: 3, evidence: 'supported' } })
    ).status(),
  ).toBe(404);
  expect(
    (
      await request.patch(api + base + '/providers/gemini', { headers, data: { enabled: false } })
    ).status(),
  ).toBe(403);
  await page.reload();
  await open.click();
  await expect(nova.getByText('Bewertung gespeichert')).toBeVisible();
  await page.screenshot({ path: info.outputPath('comparison.png') });
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await comparison.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await page.screenshot({ path: info.outputPath('comparison-mobile.png') });
  expect(await history()).toHaveLength(3);
  const getPlan = async () => planData.parse(await (await lead.get(api + entry + '/plan')).json());
  const draft = (await getPlan()).next;
  expect((await post(lead, entry + '/plan', { previous: null, revision: 1, draft })).ok()).toBe(true);
  const approved = (await getPlan()).previous;
  expect((await post(lead, entry + '/plan/approve', { planId: approved, confirm: true })).ok()).toBe(
    true,
  );
  expect((await edit(base + '/providers/anthropic', { enabled: false })).ok()).toBe(true);
  for (const step of draft.steps.slice(0, 2)) {
    const response = await post(lead, entry + '/preview', {
      planId: approved,
      planKey: step.key,
      profileId: step.profileId,
      revision: 1,
      version: step.version,
      sourceIds: [],
    });
    expect(response.status()).toBe(step.key === 'build' ? 201 : 404);
  }
  expect((await post(lead, chat + '/runs', { previewId })).status()).toBe(404);
  for (const key of ['openai', 'gemini']) {
    expect((await prepare(saved.get(key)!)).latest?.state).toBe('succeeded');
    expect((await report(key)).price?.provider).toBe(key);
  }
  // Different instructions or different source IDs must split the comparison.
  const jobs: string[] = [];
  for (const name of ['Anderer Text', 'Andere Quellen']) {
    const local = agentProfile.parse(
      await (
        await post(lead, base + '/agents', {
          name,
          lead: false,
          instructions: name === 'Anderer Text' ? 'Andere Anweisung' : agent.instructions,
        })
      ).json(),
    );
    const input = agentPreview.parse(
      await (
        await post(lead, entry + '/preview', {
          revision: 1,
          profileId: local.id,
          version: 1,
          sourceIds: name === 'Anderer Text' ? [source] : [],
        })
      ).json(),
    );
    jobs.push(await accepted(await start(lead, await prepare(input.id), input.id, randomUUID())));
  }
  await expect
    .poll(
      async () =>
        (await history()).filter((h) => jobs.includes(h.jobId) && h.state === 'succeeded').length,
      { timeout: 15000 },
    )
    .toBe(2);
  expect(new Set((await history()).map((h) => h.comparisonId)).size).toBe(3);
});

test('Arbeitsplan · Atlas und Nova übergeben an Iris, Abnahme nur mit Beleg', async ({ page }, info) => {
  page.setDefaultTimeout(12000);
  const { lead, base, chat, task, agent, message, history } = await setup(page, 2);
  const add = async (name: string) =>
    agentProfile.parse(
      await (
        await post(lead, base + '/agents', { name, instructions: 'Prüfe den Schritt.', lead: false })
      ).json(),
    );
  const nova = await add('Nova'),
    iris = await add('Iris');
  const path = chat + '/entries/' + task.id;
  const readPlan = async () => planData.parse(await (await lead.get(api + path + '/plan')).json());
  const invalid = await readPlan();
  expect(invalid.next.steps.map((s) => s.profileId)).toEqual([agent.id, nova.id, iris.id]);
  invalid.next.steps[0]!.requires = ['verify'];
  expect(
    (await post(lead, path + '/plan', { previous: null, revision: 1, draft: invalid.next })).status(),
  ).toBe(400);
  expect(await history()).toEqual([]);
  const rule = await message('Prüfe Stapellogik und Bestand.', { kind: 'knowledge' });
  await message('Stapellogik ohne Bestätigung', { kind: 'knowledge' });
  const feedData = async () => feed.parse(await (await lead.get(api + chat + '/messages')).json());
  const entry = (await feedData()).messages.find((m) => m.id === rule)?.entryId;
  expect(
    (
      await lead.patch(api + chat + '/entries/' + entry, {
        headers,
        data: { revision: 1, confirm: true },
      })
    ).ok(),
  ).toBe(true);
  const search = async () =>
    knowledgeHits.parse(await (await lead.get(api + chat + '/knowledge?q=Stapellogik')).json());
  expect((await search()).map((r) => r.id)).toEqual([rule]);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Arbeitsplan', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Arbeitsplan', exact: true });
  await panel.getByRole('button', { name: 'Plan vorschlagen' }).click();
  const planPreview = page.getByRole('dialog', { name: 'Plan vorschlagen' });
  await planPreview.getByRole('button', { name: 'Planung starten' }).click();
  await expect(panel.getByText('Vorschlag von Atlas')).toBeVisible({ timeout: 15000 });
  expect(await history()).toHaveLength(1);
  await panel.getByRole('button', { name: 'Bearbeiten' }).click();
  const firstProfile = panel.getByRole('combobox', { name: 'Profil' }).first();
  await firstProfile.selectOption(nova.id);
  await firstProfile.selectOption(agent.id);
  await panel.getByRole('button', { name: 'Entwurf speichern' }).click();
  await expect(panel.getByRole('button', { name: 'Plan freigeben' })).toBeVisible();
  const planId = (await readPlan()).previous;
  const verify = () =>
    post(lead, path + '/preview', {
      planId,
      planKey: 'verify',
      profileId: iris.id,
      revision: 1,
      version: 1,
      sourceIds: [],
    });
  expect((await verify()).status()).toBe(409);
  await panel.getByRole('button', { name: 'Plan freigeben' }).click();
  await expect(panel.getByText('Freigegeben von Mira')).toBeVisible();
  expect((await verify()).status()).toBe(409);
  await expect(panel.getByRole('button', { name: 'Schritt starten' })).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('plan.png') });
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  const step = (title: string) => panel.getByRole('region', { name: title });
  const preview = page.getByRole('dialog', { name: 'Schritt prüfen' });
  const review = step('Inventar prüfen');
  const runInventory = async (revision: number) => {
    for (const name of ['Stapellogik', 'Speicherung']) {
      await step(name).getByRole('button', { name: 'Schritt starten' }).click();
      if (revision === 1 && name === 'Stapellogik') {
        await preview.locator('summary').click();
        await preview.getByRole('searchbox').fill('Stapellogik');
        await preview.getByRole('button', { name: 'Suchen' }).click();
        await preview.getByRole('checkbox', { name: /Bestätigtes Wissen/ }).check();
        await preview.locator('summary').click();
        await expect(preview.getByText('Prüfe Stapellogik und Bestand.').last()).toBeVisible();
      }
      await preview.getByRole('button', { name: 'Schritt starten' }).click();
      await expect(preview).toHaveCount(0);
    }
    for (const name of ['Stapellogik', 'Speicherung']) {
      await step(name).getByRole('button', { name: 'Ergebnis freigeben' }).click();
      await expect(step(name).getByText('Abgenommen', { exact: true })).toBeVisible();
      if (revision === 1 && name === 'Stapellogik') expect((await verify()).status()).toBe(409);
    }
    const progress = (await readPlan()).progress;
    const inputs = ['build', 'store'].map((key) => progress.find((p) => p.key === key)?.messageId);
    await review.getByRole('button', { name: 'Schritt starten' }).click();
    await expect(preview.getByText(/Freigegebenes Ergebnis/)).toHaveCount(2);
    await preview.getByRole('button', { name: 'Schritt starten' }).click();
    await expect(review.getByText(/2 freigegebene Vorgängerergebnisse/)).toBeVisible({
      timeout: 12000,
    });
    const result = (await history()).find((h) => h.revision === revision && h.profileName === 'Iris');
    expect(result?.sourceIds).toEqual(inputs);
    expect(result?.stepName).toBe('Inventar prüfen');
    const reply = (await feedData()).messages.find((m) => m.id === result?.messageId);
    expect(reply?.agent?.stepName).toBe('Inventar prüfen');
  };
  await runInventory(1);
  await expect(review.getByText(/29, 30 und 31/).last()).toBeVisible();
  const checked = (await readPlan()).progress.find((p) => p.key === 'verify');
  const approve = { planId, key: 'verify', jobId: checked?.jobId, confirm: true };
  expect((await post(lead, path + '/plan/release', approve)).status()).toBe(400);
  expect(
    (await post(lead, path + '/plan/release', { ...approve, evidenceId: checked?.messageId })).status(),
  ).toBe(404);
  const evidence = await message('Prüfprotokoll · 29, 30, 31 und Wiederbeitritt geprüft.');
  const confirm = review.getByRole('button', { name: 'Als bestanden bestätigen' });
  await expect(confirm).toBeDisabled();
  await review.getByRole('combobox').selectOption(evidence);
  await confirm.click();
  await expect(review.getByText('Bestanden', { exact: true })).toBeVisible();
  await review.getByRole('button', { name: 'Als Wissen vorschlagen' }).click();
  await expect(review.getByText('Als Wissen vorgeschlagen', { exact: true })).toBeVisible();

  const completed = await readPlan();
  const knowledge = completed.progress.find((p) => p.key === 'verify')?.knowledgeId;
  expect((await feedData()).entries.find((e) => e.id === knowledge)?.approvedBy).toBeNull();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await panel.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.screenshot({ path: info.outputPath('plan-mobile.png') });
  await message('Neue Stapellogik', { kind: 'knowledge', entryId: entry, revision: 1 });
  expect(await search()).toEqual([]);
  expect((await verify()).status()).toBe(404);
  await message('Inventar mit 40 Plätzen.', { kind: 'task', entryId: task.id, revision: 1 });
  await expect(panel.getByRole('alert')).toContainText('geändert');
  const changed = await readPlan();
  expect(changed.current).toBeNull();
  expect(changed.next.steps[0]).toMatchObject({ profileId: agent.id, manual: true });
  expect(changed.next.steps[2]?.criteria).toContain('39, 40 und 41');
  expect(changed.progress).toEqual([]);
  expect((await verify()).status()).toBe(409);
  await panel.getByRole('button', { name: 'Arbeitsplan schließen' }).click();
  await page.getByRole('button', { name: 'Arbeitsplan', exact: true }).click();
  await panel.getByRole('button', { name: 'Bearbeiten' }).click();
  await panel.getByRole('button', { name: 'Entwurf speichern' }).click();
  await panel.getByRole('button', { name: 'Plan freigeben' }).click();
  await runInventory(2);
  await expect(review.getByText(/39, 40 und 41/).last()).toBeVisible();
  await expect(confirm).toBeDisabled();
});

test('Arbeitsplan · Rechte, gemeinsame Schritte, Eingabelimit und gesperrte Altversionen', async ({
  page,
  request,
}) => {
  const { lead, base, chat, task, agent, message, history, prepare } = await setup(page, 0);
  const path = chat + '/entries/' + task.id;
  const readPlan = async () => planData.parse(await (await lead.get(api + path + '/plan')).json());
  const nova = agentProfile.parse(
    await (
      await post(lead, base + '/agents', { name: 'Nova', lead: false, instructions: 'Prüfe.' })
    ).json(),
  );
  const email = 'plan@example.org',
    password = randomUUID();
  const link = z
    .object({ url: z.url() })
    .parse(await (await post(lead, base + '/invitations', { email, role: 'developer' })).json());
  expect(
    (
      await post(request, 'invitations/accept', {
        token: new URL(link.url).hash.slice(1),
        name: 'Lea',
        password,
      })
    ).ok(),
  ).toBe(true);
  await login(request, email, password);
  const draft = (await readPlan()).next;
  const initial = { previous: null, revision: 1, draft };
  expect(
    (await post(request, path + '/plan/automation', { action: 'enable', confirm: true })).status(),
  ).toBe(403);
  expect((await post(request, path + '/plan', initial)).status()).toBe(403);
  expect((await post(lead, path + '/plan', initial)).ok()).toBe(true);
  expect((await post(lead, path + '/plan', initial)).status()).toBe(409);
  const first = (await readPlan()).previous;
  const approve = (planId: string | null, client = lead) =>
    post(client, path + '/plan/approve', { planId, confirm: true });
  expect((await approve(first, request)).status()).toBe(403);
  expect((await approve(first)).ok()).toBe(true);
  const draftStep = (
    planId: string | null,
    profileId = agent.id,
    revision = 1,
    sourceIds: string[] = [],
    client = lead,
  ) =>
    post(client, path + '/preview', {
      planId,
      planKey: 'build',
      profileId,
      version: 1,
      revision,
      sourceIds,
    });
  expect((await draftStep(first, nova.id)).status()).toBe(409);
  const sources: string[] = [];
  for (let n = 0; n < 5; n++) sources.push(await message('K'.repeat(9800)));
  expect((await draftStep(first, agent.id, 1, sources)).status()).toBe(422);
  const pending = agentPreview.parse(await (await draftStep(first)).json());
  const plan = await prepare(pending.id);
  const job = await accepted(await start(lead, plan, pending.id, randomUUID()));
  const other = agentPreview.parse(await (await draftStep(first, agent.id, 1, [], request)).json());
  expect((await start(request, await prepare(other.id, request), other.id, randomUUID())).status()).toBe(
    409,
  );
  draft.steps[0]!.profileId = nova.id;
  const edit = { previous: first, revision: 1, draft };
  expect(
    (
      await post(request, path + '/plan', { ...edit, draft: { ...draft, goal: 'Ziel geändert' } })
    ).status(),
  ).toBe(403);
  expect((await post(request, path + '/plan', edit)).ok()).toBe(true);
  const second = await readPlan();
  expect(second.approvedBy).toBeNull();
  expect(second.current?.steps[0]?.manual).toBe(true);
  expect((await history()).find((h) => h.jobId === job)).toMatchObject({
    state: 'blocked',
    billing: { state: 'released' },
  });
  expect((await draftStep(first)).status()).toBe(409);
  expect((await approve(second.previous)).ok()).toBe(true);
  const ready = agentPreview.parse(await (await draftStep(second.previous, nova.id)).json());
  const queued = await accepted(await start(lead, await prepare(ready.id), ready.id, randomUUID()));
  await message('Jetzt mit 40 Plätzen.', { kind: 'task', entryId: task.id, revision: 1 });
  expect((await history()).find((h) => h.jobId === queued)).toMatchObject({
    state: 'blocked',
    billing: { state: 'released' },
  });
  const fresh = await readPlan();
  expect(fresh.next.steps[0]).toMatchObject({ manual: true, profileId: nova.id });
  expect(fresh.next.steps[2]!.criteria).toContain('39, 40 und 41');
  expect(
    (
      await post(lead, path + '/plan', { revision: 2, previous: fresh.previous, draft: fresh.next })
    ).ok(),
  ).toBe(true);
  const third = await readPlan();
  expect((await draftStep(third.previous, nova.id, 2)).status()).toBe(409);
  expect((await approve(third.previous)).ok()).toBe(true);
  const current = agentPreview.parse(await (await draftStep(third.previous, nova.id, 2)).json());
  expect(current.task).toContain('40 Plätzen');
  expect(current.sources).toEqual([]);
  const tariff = {
    inputRate: '1',
    outputRate: '1',
    validUntil: new Date(Date.now() + 86400000).toISOString(),
  };
  expect((await lead.patch(api + 'billing/simulation', { headers, data: tariff })).ok()).toBe(true);
  expect((await draftStep(third.previous, nova.id, 2)).status()).toBe(409);
  expect((await history()).every((h) => h.state === 'blocked')).toBe(true);
});

test('GitHub · Vorschau, fester Commit, Quellenlink und Entzug ohne Cache', async ({ page }, info) => {
  const { lead, chat, task, agent, prepare, history } = await setup(page, 2, 'Atlas', '', true);
  const url = api + chat + '/github';
  const file = 'src/Inventar.luau';
  const status = async () => githubStatus.parse(await (await lead.get(url)).json());
  const inspect = async () => {
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  };
  page.setDefaultTimeout(12000);
  await page.setViewportSize({ width: 1440, height: 1190 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('link', { name: 'GitHub-Quellen' }).click();
  await page.getByLabel('Repository', { exact: true }).fill('Studio/Spiel');
  await page.getByLabel('Installations-ID').fill('742');
  await page.getByLabel('Dateipfade').fill(file);
  await page.getByRole('button', { name: 'Freigabe anlegen' }).click();
  await expect(page.getByRole('heading', { name: 'Studio/Spiel' })).toBeVisible();
  await inspect();
  await page.screenshot({ path: info.outputPath('github-settings.png') });
  const binding = (await status()).bindings[0]!;
  expect(binding.external).toBe(false);
  const draftPath = chat + '/entries/' + task.id + '/preview';
  const draft = (from = 2) => ({
    revision: 1,
    profileId: agent.id,
    version: 1,
    sourceIds: [],
    github: { bindingId: binding.id, version: 1, files: [{ path: file, from, to: 3 }] },
  });
  const invalid = draft();
  invalid.github.files[0]!.path = 'src/Andere.luau';
  expect((await post(lead, draftPath, invalid)).status()).toBe(404);
  expect(
    (
      await post(lead, draftPath, { ...draft(), github: { ...draft().github, commit: 'a'.repeat(40) } })
    ).status(),
  ).toBe(400);
  await page.getByRole('link', { name: 'Zurück zum Projekt' }).click();
  await page.getByRole('button', { name: 'Atlas fragen' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'GitHub-Quelle auswählen' }).click();
  await dialog.getByRole('checkbox', { name: file }).check();
  const check = dialog.getByRole('button', { name: 'Ausschnitte prüfen' });
  const launch = dialog.getByRole('button', { name: 'Lauf starten' });
  await expect(launch).toBeDisabled();
  await dialog.getByLabel('Bis Zeile').fill('3');
  await dialog.getByLabel('Von Zeile').fill('2');
  await check.click();
  await expect(dialog.locator('pre')).toHaveText('local slots = 30\nreturn slots');
  await expect(dialog).not.toContainText('Nicht ausgewählt');
  await expect(dialog).toContainText('a'.repeat(40));
  await inspect();
  await launch.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('github.png') });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await launch.scrollIntoViewIfNeeded();
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await dialog.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.screenshot({ path: info.outputPath('github-mobile.png') });
  await page.setViewportSize({ width: 1440, height: 1190 });
  await dialog.getByLabel('Von Zeile').fill('3');
  await expect(launch).toBeDisabled();
  await expect(dialog.locator('pre')).toHaveCount(0);
  await dialog.getByLabel('Von Zeile').fill('2');
  await check.click();
  await expect(launch).toBeEnabled();
  instance.githubState('changed');
  await launch.click();
  const refs = page.getByRole('button', { name: 'GitHub-Quellen prüfen' });
  await refs.click();
  const link = page.getByRole('link', { name: /Inventar.luau/ });
  await expect(link).toHaveAttribute(
    'href',
    'https://github.com/Studio/Spiel/blob/' + 'a'.repeat(40) + '/' + file + '#L2-L3',
  );
  await expect(page.getByText(/Branch hat sich geändert/)).toBeVisible();
  const [job] = await history();
  expect(job?.githubCount).toBe(1);
  const refUrl = url + '/references/' + job!.jobId;
  await page.screenshot({ path: info.outputPath('github-reply.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await link.scrollIntoViewIfNeeded();
  expect(await link.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('github-reply-mobile.png') });
  instance.githubState('offline');
  await refs.click();
  await expect(page.getByText(/Aktualität unbekannt.*Letzter Abgleich/)).toBeVisible();
  await expect(link).toHaveCount(0);
  const offline = (await (await lead.get(refUrl)).json()) as unknown;
  expect(offline).toEqual({ state: 'unknown', files: [], checkedAt: expect.any(String) });
  await page.reload();
  await refs.click();
  await expect(page.getByText(/Aktualität unbekannt.*Letzter Abgleich/)).toBeVisible();
  await expect(link).toHaveCount(0);
  instance.githubState('ok');
  const preview = agentPreview.parse(await (await post(lead, draftPath, draft(3))).json());
  const plan = await prepare(preview.id);
  expect(plan.runId).not.toBe(job?.runId);
  const id = await accepted(await start(lead, plan, preview.id, randomUUID()));
  await expect
    .poll(async () => (await history()).find((v) => v.jobId === id)?.state, { intervals: [100] })
    .toBe('dispatching');
  instance.githubState('revoked');
  expect((await lead.get(refUrl)).status()).toBe(404);
  const hidden = await status();
  expect(hidden.bindings).toEqual([]);
  expect(JSON.stringify(hidden)).not.toContain(file);
  expect((await post(lead, draftPath + '/' + preview.id + '/simulate', {})).status()).toBe(404);
  await expect.poll(async () => (await history()).find((v) => v.jobId === id)?.state).toBe('blocked');
  expect((await history())[0]?.result).toBeNull();
  expect(
    (
      await lead.patch(url + '/' + binding.id, {
        headers,
        data: { version: 1, paths: [], external: false },
      })
    ).ok(),
  ).toBe(true);
  instance.githubState('ok');
  expect((await lead.get(refUrl)).status()).toBe(404);
  expect((await status()).bindings).toEqual([]);
});

test('GitHub · kanalgebundene Rechte, getrennte Modellfreigabe und blockierte Warteschlange', async ({
  page,
  request,
}) => {
  const { lead, base, chat, task, agent, prepare, history } = await setup(
    page,
    0,
    'Atlas',
    'only-an-e2e-fixture',
    true,
  );
  const path = chat + '/github';
  const register = {
    installationId: 742,
    repository: 'Studio/Spiel',
    branch: 'main',
    paths: ['src/Inventar.luau', 'Plan.md'],
    external: false,
  };
  const edit = (path: string, data: unknown, client = lead) =>
    client.patch(api + path, { data, headers });
  const read = async () => githubStatus.parse(await (await lead.get(api + path)).json()).bindings[0]!;
  const email = 'second@example.org',
    password = randomUUID();
  const link = z
    .object({ url: z.url() })
    .parse(await (await post(lead, base + '/invitations', { email, role: 'guest' })).json());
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
  const member = state.parse(await (await request.get(api + 'state')).json()).user!;
  expect((await request.get(api + path)).status()).toBe(403);
  expect((await post(lead, path, register)).ok()).toBe(true);
  let binding = await read();
  const other = project.parse(await (await post(lead, 'projects', { name: 'Privat' })).json());
  const [room] = channel
    .array()
    .parse(await (await lead.get(api + 'projects/' + other.id + '/channels')).json());
  const from = (id: string) => ({
    profileId: agent.id,
    version: 1,
    revision: 1,
    sourceIds: [],
    github: { bindingId: id, version: 1, files: [{ path: register.paths[0], from: 2, to: 2 }] },
  });
  const previewPath = chat + '/entries/' + task.id + '/preview';
  expect(
    (
      await post(lead, 'channels/' + room!.id + '/entries/' + task.id + '/preview', from(binding.id))
    ).status(),
  ).toBe(404);
  expect((await post(request, previewPath, from(binding.id))).status()).toBe(403);
  expect((await edit(base + '/members/' + member.id, { role: 'lead' })).ok()).toBe(true);
  expect((await post(request, path, register)).status()).toBe(403);
  const restrict = (paths: string[], external = false, version = 1) =>
    edit(path + '/' + binding.id, { version, paths, external }, request);
  expect((await restrict(['Fake.md'])).status()).toBe(403);
  expect((await restrict(register.paths, true)).status()).toBe(403);
  const draft = agentPreview.parse(await (await post(lead, previewPath, from(binding.id))).json());
  expect((await restrict([register.paths[0]!])).ok()).toBe(true);
  expect((await restrict([])).status()).toBe(409);
  expect((await post(lead, chat + '/runs', { previewId: draft.id })).status()).toBe(404);
  const prices = {
    validUntil: new Date(Date.now() + 86400000).toISOString(),
    inputRate: '2',
    cachedRate: '1',
    outputRate: '8',
  };
  expect((await edit('billing/providers/openai', prices)).ok()).toBe(true);
  expect((await edit(base + '/providers/openai', { enabled: true })).ok()).toBe(true);
  const live = agentProfile.parse(
    await (
      await post(lead, base + '/agents', {
        name: 'Nova',
        lead: false,
        instructions: agent.instructions,
        provider: 'openai',
      })
    ).json(),
  );
  const payload = from(binding.id);
  payload.github.version = 2;
  payload.profileId = live.id;
  expect((await post(lead, previewPath, payload)).status()).toBe(403);
  expect((await restrict([], false, 2)).ok()).toBe(true);
  expect((await post(lead, path, { ...register, external: true })).ok()).toBe(true);
  binding = await read();
  const preview = agentPreview.parse(
    await (await post(lead, previewPath, { ...from(binding.id), profileId: live.id })).json(),
  );
  const plan = await prepare(preview.id);
  expect((await start(lead, plan, preview.id, randomUUID())).status()).toBe(403);
  const send = () =>
    post(
      lead,
      'runs/' + plan.runId + '/steps/' + plan.stepId + '/start',
      {
        previewId: preview.id,
        planVersion: plan.planVersion,
        attempt: 1,
        publishToChannel: true,
        confirmProvider: 'openai',
      },
      randomUUID(),
    );
  expect((await send()).status()).toBe(422);
  for (const scope of ['instance', 'project']) {
    expect(
      (
        await edit(base + '/budgets', {
          scope,
          book: 'live',
          month: new Date().toISOString().slice(0, 7),
          limit: '1',
          perCall: '0.03',
        })
      ).ok(),
    ).toBe(true);
  }
  const job = await accepted(await send());
  const pending = agentPreview.parse(await (await post(lead, previewPath, from(binding.id))).json());
  const blocked = await accepted(await start(lead, await prepare(pending.id), pending.id, randomUUID()));
  instance.githubState('revoked');
  await instance.restart(2);
  await expect
    .poll(async () => (await history()).filter((v) => v.state === 'blocked').length, { timeout: 15000 })
    .toBe(2);
  expect((await history()).map((r) => r.jobId).sort()).toEqual([job, blocked].sort());
  expect((await history()).every((v) => v.billing?.state === 'released' && !v.result)).toBe(true);
  instance.githubState('ok');
  const retry = await accepted(
    await post(
      lead,
      'runs/' + plan.runId + '/steps/' + plan.stepId + '/start',
      {
        previewId: preview.id,
        planVersion: plan.planVersion,
        attempt: 2,
        publishToChannel: true,
        confirmProvider: 'openai',
      },
      randomUUID(),
    ),
  );
  await expect
    .poll(async () => (await history()).find((v) => v.jobId === retry)?.state, { timeout: 12000 })
    .toBe('succeeded');
  expect(JSON.stringify(await history())).not.toContain('local slots');
});

test('GitHub und MCP · entzogene Quellen sperren auch indirekte Übergaben im Arbeitsplan', async ({
  page,
}) => {
  const { lead, chat, task, agent, prepare, history } = await setup(page, 2, 'Atlas', '', true, true);
  const mcp = chat + '/mcp';
  const readTools = async () => mcpStatus.parse(await (await lead.get(api + mcp)).json());
  const grant = {
    serverKey: (await readTools()).server!.key,
    profileId: agent.id,
    version: 1,
    dailyLimit: 5,
    timeoutMs: 5000,
    external: false,
    confirmFree: true,
  };
  expect((await post(lead, mcp + '/grants', grant)).ok()).toBe(true);
  const grantId = (await readTools()).grants[0]!.id;
  const rule = toolSource.parse(
    await (
      await post(lead, mcp + '/calls', {
        grantId,
        entryId: task.id,
        revision: 1,
        requestId: randomUUID(),
        topic: 'inventory',
        confirm: true,
      })
    ).json(),
  );
  const path = chat + '/entries/' + task.id;
  const readPlan = async () => planData.parse(await (await lead.get(api + path + '/plan')).json());
  const draft = (await readPlan()).next;
  for (const [index, step] of draft.steps.entries()) {
    step.profileId = agent.id;
    step.requires = index ? [draft.steps[index - 1]!.key] : [];
  }
  const file = 'src/Inventar.luau';
  expect(
    (
      await post(lead, chat + '/github', {
        installationId: 742,
        repository: 'Studio/Spiel',
        branch: 'main',
        paths: [file],
        external: false,
      })
    ).ok(),
  ).toBe(true);
  const [binding] = githubStatus.parse(await (await lead.get(api + chat + '/github')).json()).bindings;
  const github = {
    bindingId: binding!.id,
    version: binding!.version,
    files: [{ path: file, from: 2, to: 3 }],
  };
  expect((await post(lead, path + '/plan', { previous: null, revision: 1, draft })).ok()).toBe(true);
  const planId = (await readPlan()).previous;
  expect((await post(lead, path + '/plan/approve', { planId, confirm: true })).ok()).toBe(true);
  const preview = (planKey: string) =>
    post(lead, path + '/preview', {
      planId,
      planKey,
      profileId: agent.id,
      revision: 1,
      version: 1,
      sourceIds: [],
      github: planKey === 'build' ? github : undefined,
      mcpCallId: planKey === 'build' ? rule.id : undefined,
    });
  for (const key of ['build', 'store']) {
    const data = agentPreview.parse(await (await preview(key)).json());
    expect(data.sources.map((s) => s.kind)).toEqual(key === 'build' ? ['github', 'mcp'] : ['handoff']);
    const jobId = await accepted(await start(lead, await prepare(data.id), data.id, randomUUID()));
    await expect
      .poll(async () => (await history()).find((row) => row.jobId === jobId)?.state, { timeout: 15000 })
      .toBe('succeeded');
    const release = () => post(lead, path + '/plan/release', { planId, key, jobId, confirm: true });
    instance.githubState('revoked');
    expect((await release()).status()).toBe(404);
    instance.githubState('ok');
    expect((await release()).ok()).toBe(true);
  }
  const last = agentPreview.parse(await (await preview('verify')).json());
  expect(last.sources.map((s) => s.kind)).toEqual(['handoff']);
  expect(JSON.stringify(last)).not.toContain(file);
  expect(JSON.stringify(last)).not.toContain(rule.body);
  instance.githubState('revoked');
  expect((await preview('verify')).status()).toBe(404);
  expect((await post(lead, chat + '/runs', { previewId: last.id })).status()).toBe(404);
  expect((await post(lead, path + '/plan/knowledge', { planId, key: 'store' })).status()).toBe(404);
  instance.githubState('ok');
  expect((await preview('verify')).ok()).toBe(true);
  expect(
    (await lead.patch(api + mcp + '/grants/' + grantId, { headers, data: { revoke: true } })).ok(),
  ).toBe(true);
  expect((await preview('verify')).status()).toBe(404);
  expect((await post(lead, chat + '/runs', { previewId: last.id })).status()).toBe(404);
  expect((await post(lead, path + '/plan/knowledge', { planId, key: 'store' })).status()).toBe(404);
});

test('MCP · Freigabe, lokales Werkzeug, Quellenprüfung und Widerruf', async ({ page }, info) => {
  const { lead, chat, history } = await setup(page, 2, 'Atlas', '', false, true);
  const path = chat + '/mcp';
  const read = async () => mcpStatus.parse(await (await lead.get(api + path)).json());
  const inspect = async () => {
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  };
  page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 1440, height: 1120 });
  await page.goto('/');
  const openSettings = page.getByRole('link', { name: 'MCP-Werkzeuge' });
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await openSettings.click();
  const save = page.getByRole('button', { name: 'Werkzeug prüfen und freigeben' });
  await expect(save).toBeDisabled();
  await page.getByLabel('Aufrufe pro Tag').fill('2');
  await page.getByRole('checkbox', { name: /kostenlos/ }).check();
  await inspect();
  await save.click();
  await expect(page.getByText('Freigegeben', { exact: true })).toBeVisible();
  expect((await read()).grants[0]).toMatchObject({
    active: true,
    external: false,
    used: 0,
    dailyLimit: 2,
  });
  await page.getByRole('link', { name: 'Zurück zum Projekt' }).click();
  await page.getByRole('button', { name: 'Atlas fragen' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'MCP-Werkzeug auswählen' }).click();
  const call = dialog.getByRole('button', { name: 'Regel abrufen' });
  await expect(dialog).toContainText('topic = "inventory"');
  await call.click();
  const apply = dialog.getByRole('button', { name: 'Als Quelle übernehmen' });
  await expect(apply).toBeVisible();
  const launch = dialog.getByRole('button', { name: 'Lauf starten' });
  await expect(launch).toBeDisabled();
  await expect(dialog).toContainText('Gleiche Gegenstände belegen gemeinsam einen Platz.');
  expect(await history()).toEqual([]);
  await inspect();
  await page.screenshot({ path: info.outputPath('mcp-rule.png') });
  await apply.click();
  await expect(dialog.getByRole('heading', { name: /MCP · Inventar/ })).toBeVisible();
  await expect(launch).toBeEnabled();
  await dialog.getByRole('button', { name: 'Simulation testen' }).click();
  await expect(dialog).toContainText('eine zusätzliche Quelle');
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  expect((await read()).calls).toHaveLength(1);
  await page.getByRole('button', { name: 'Atlas fragen' }).click();
  await dialog.getByRole('button', { name: 'MCP-Werkzeug auswählen' }).click();
  await dialog.getByLabel('Thema').selectOption('storage');
  await expect(dialog).toContainText('topic = "storage"');
  await call.click();
  await apply.click();
  await expect(dialog.getByRole('heading', { name: /MCP · Speicherung/ })).toBeVisible();
  await launch.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('mcp.png') });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await dialog.evaluate((el) => (el.scrollTop = el.scrollHeight));
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await page.screenshot({ path: info.outputPath('mcp-mobile.png') });
  await launch.click();
  await page.getByRole('button', { name: 'MCP-Quelle prüfen' }).click();
  await expect(page.getByText(/Speicherung · lookup_rule/)).toBeVisible();
  const [job] = await history();
  expect(job?.hasTool).toBe(true);
  const data = await read();
  expect(data.calls).toHaveLength(2);
  expect(data.calls[0]).toMatchObject({ state: 'succeeded', revision: 'demo-1' });
  expect(JSON.stringify(data)).not.toContain('Gleiche Gegenstände');
  const url = api + path + '/references/' + job!.jobId;
  expect(await (await lead.get(url)).json()).toMatchObject({
    callId: data.calls[0]?.id,
    topic: 'storage',
  });
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await openSettings.click();
  await expect(page.getByText('2 von 2 Aufrufen')).toBeVisible();
  await inspect();
  await page.screenshot({ path: info.outputPath('mcp-settings.png') });
  await page.getByRole('button', { name: 'Freigabe widerrufen' }).click();
  await page.getByRole('button', { name: 'Widerruf bestätigen' }).click();
  await expect(save).toBeVisible();
  expect((await lead.get(url)).status()).toBe(404);
  expect(await instance.toolErased(data.calls[0]!.id)).toBe(true);
});
test('MCP · Kanalgrenzen, Ablauf, Tageslimit und separate Modellfreigabe', async ({ page, request }) => {
  const { lead, chat, base, task, agent, owner, history, prepare } = await setup(
    page,
    0,
    'Atlas',
    'only-an-e2e-fixture',
    false,
    true,
  );
  const path = chat + '/mcp';
  const read = async () => mcpStatus.parse(await (await lead.get(api + path)).json());
  const current = await read();
  const info = {
    serverKey: current.server!.key,
    profileId: agent.id,
    version: 1,
    dailyLimit: 2,
    timeoutMs: 5000,
    external: false,
    confirmFree: true,
  };
  const allow = (data: object) => post(lead, path + '/grants', { ...info, ...data });
  expect((await allow({ url: 'https://example.org/mcp' })).status()).toBe(400);
  expect((await allow({ confirmFree: false })).status()).toBe(400);
  expect((await allow({ serverKey: '0'.repeat(64) })).status()).toBe(409);
  expect((await allow({})).ok()).toBe(true);
  const [grant] = (await read()).grants;
  const input = {
    grantId: grant!.id,
    entryId: task.id,
    revision: 1,
    requestId: randomUUID(),
    topic: 'inventory',
    confirm: true,
  };
  const call = (extra: object = {}) => post(lead, path + '/calls', { ...input, ...extra });
  for (const extra of [
    { topic: 1 },
    { topic: 'github_write' },
    { confirm: false },
    { name: 'write' },
    { url: 'http://localhost/mcp' },
  ]) {
    expect((await call(extra)).status()).toBe(400);
  }
  const other = channel.parse(
    await (await post(lead, base + '/channels', { name: 'Intern', private: true, members: [] })).json(),
  );
  expect((await post(lead, 'channels/' + other.id + '/mcp/calls', input)).status()).toBe(404);
  const first = toolSource.parse(await (await call()).json());
  expect(toolSource.parse(await (await call()).json())).toEqual(first);
  expect((await call({ topic: 'testing' })).status()).toBe(409);
  const previewPath = chat + '/entries/' + task.id + '/preview';
  const from = (mcpCallId: string, profileId = agent.id) => ({
    revision: 1,
    profileId,
    version: 1,
    sourceIds: [],
    mcpCallId,
  });
  await login(request, owner.email, owner.password);
  expect((await post(request, previewPath, from(first.id))).status()).toBe(404);
  expect((await read()).grants[0]?.used).toBe(1);
  await instance.expireTool(first.id);
  expect((await post(lead, previewPath, from(first.id))).status()).toBe(404);
  const race = await Promise.all([call({ requestId: randomUUID() }), call({ requestId: randomUUID() })]);
  expect(race.filter((r) => r.ok())).toHaveLength(1);
  expect(race.find((r) => !r.ok())?.status()).toBe(429);
  const second = toolSource.parse(await race.find((r) => r.ok())!.json());
  const draft = agentPreview.parse(await (await post(lead, previewPath, from(second.id))).json());
  const blocked = await accepted(await start(lead, await prepare(draft.id), draft.id, randomUUID()));
  const edit = (path: string, data: object) => lead.patch(api + path, { data, headers });
  expect((await edit(path + '/grants/' + grant!.id, { revoke: true })).ok()).toBe(true);
  expect((await post(lead, chat + '/runs', { previewId: draft.id })).status()).toBe(404);
  expect((await allow({})).ok()).toBe(true);
  const replacement = (await read()).grants[0]!;
  expect((await call({ grantId: replacement.id, requestId: randomUUID() })).status()).toBe(429);
  expect((await read()).calls).toHaveLength(2);
  expect(
    (
      await edit('billing/providers/openai', {
        validUntil: new Date(Date.now() + 86400000).toISOString(),
        inputRate: '2',
        cachedRate: '1',
        outputRate: '8',
      })
    ).ok(),
  ).toBe(true);
  expect((await edit(base + '/providers/openai', { enabled: true })).ok()).toBe(true);
  const live = agentProfile.parse(
    await (
      await post(lead, base + '/agents', {
        name: 'Nova',
        lead: false,
        instructions: agent.instructions,
        provider: 'openai',
      })
    ).json(),
  );
  expect((await allow({ profileId: live.id })).status()).toBe(403);
  expect((await allow({ profileId: live.id, external: true })).ok()).toBe(true);
  const liveGrant = (await read()).grants.find((g) => g.profileId === live.id)!;
  const source = toolSource.parse(
    await (await call({ requestId: randomUUID(), grantId: liveGrant.id, topic: 'storage' })).json(),
  );
  expect((await post(lead, previewPath, from(source.id))).status()).toBe(404);
  const preview = agentPreview.parse(
    await (await post(lead, previewPath, from(source.id, live.id))).json(),
  );
  const plan = await prepare(preview.id);
  expect((await start(lead, plan, preview.id, randomUUID())).status()).toBe(403);
  const send = () =>
    post(
      lead,
      'runs/' + plan.runId + '/steps/' + plan.stepId + '/start',
      {
        previewId: preview.id,
        planVersion: plan.planVersion,
        attempt: 1,
        publishToChannel: true,
        confirmProvider: 'openai',
      },
      randomUUID(),
    );
  expect((await send()).status()).toBe(422);
  for (const scope of ['instance', 'project']) {
    expect(
      (
        await edit(base + '/budgets', {
          scope,
          book: 'live',
          month: new Date().toISOString().slice(0, 7),
          limit: '1',
          perCall: '0.03',
        })
      ).ok(),
    ).toBe(true);
  }
  const job = await accepted(await send());
  await instance.restart(2);
  await expect
    .poll(async () => (await history()).find((v) => v.jobId === job)?.state, { timeout: 15000 })
    .toBe('succeeded');
  await expect
    .poll(async () => (await history()).find((v) => v.jobId === blocked)?.state)
    .toBe('blocked');
  expect((await history()).find((v) => v.jobId === blocked)?.billing?.state).toBe('released');
  expect((await read()).calls).toHaveLength(3);
  expect(JSON.stringify(await history())).not.toContain('Speichere pro Stapel');
});

async function approvedAutomation(room: Awaited<ReturnType<typeof setup>>, size?: number) {
  const { lead, chat, task } = room;
  const path = chat + '/entries/' + task.id + '/plan';
  const read = async () => planData.parse(await (await lead.get(api + path)).json());
  const change = (action: string, data: object = {}, client = lead) =>
    post(client, path + '/automation', { action, confirm: true, ...data });
  const save = async () => {
    const initial = await read();
    const draft = initial.next;
    if (size)
      draft.steps = Array.from({ length: size }, (_, i) => ({
        ...draft.steps[0]!,
        key: 'step' + i,
        title: 'Schritt ' + (i + 1) + ' @Atlas',
      }));
    expect(
      (await post(lead, path, { draft, previous: initial.previous, revision: initial.revision })).ok(),
    ).toBe(true);
    const planId = (await read()).previous!;
    expect((await change('start', { planId, expected: null })).status()).toBe(409);
    expect((await post(lead, path + '/approve', { planId, confirm: true })).ok()).toBe(true);
    return planId;
  };
  const planId = await save();
  const command = (action: string, expected: string | null = null) =>
    change(action, { planId, expected });
  return { read, save, change, command, planId, path };
}

test('Automatik · zwei parallele Schritte, geprüfte Übergabe, Stopp vor dem letzten Ergebnis', async ({
  page,
}, info) => {
  page.setDefaultTimeout(15000);
  const room = await setup(page, 2);
  const { read, command } = await approvedAutomation(room);
  expect((await command('start')).status()).toBe(409);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Arbeitsplan', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Arbeitsplan', exact: true });
  await panel.getByRole('button', { name: 'Automatik im Projekt erlauben' }).click();
  expect(await room.history()).toHaveLength(0);
  await panel.getByRole('button', { name: 'Automatik für Version 1 starten' }).click();
  await expect(panel.getByText('Automatik aktiv')).toBeVisible();
  await expect
    .poll(async () => (await room.history()).filter((j) => j.state === 'succeeded').length, {
      timeout: 16000,
    })
    .toBe(2);
  const release = panel.getByRole('button', { name: 'Ergebnis freigeben' });
  await expect(release).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('automatik.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath('automatik-mobil.png') });
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await release.first().click();
  await expect(release).toHaveCount(1);
  expect((await read()).automation.calls).toBe(2);
  await release.click();
  await expect(panel.getByText(/2 freigegebene Vorgängerergebnisse/)).toBeVisible({ timeout: 15000 });
  await panel.getByRole('button', { name: 'Automatik stoppen' }).click();
  await expect(panel.getByText('Gestoppt', { exact: true })).toBeVisible();
  expect((await read()).automation).toMatchObject({ state: 'stopped', calls: 3, corrections: 0 });
  expect((await command('start')).status()).toBe(409);
  expect(await room.history()).toHaveLength(3);
});

test('Automatik · Neustart, Stopp und wiederholte Freigaben erlauben höchstens eine Korrektur', async ({
  page,
}) => {
  const room = await setup(page, 0);
  const { read, change, command } = await approvedAutomation(room, 1);
  expect((await change('enable')).ok()).toBe(true);
  const race = await Promise.all([command('start'), command('start')]);
  expect(race.map((r) => r.status()).sort()).toEqual([201, 409]);
  const first = (await read()).automation;
  expect(first).toMatchObject({ calls: 1, state: 'active' });
  await instance.restart(0);
  expect((await read()).automation).toMatchObject({ state: 'restart', calls: 1 });
  expect((await room.history())[0]?.state).toBe('cancelled');
  expect((await command('start', first.id)).ok()).toBe(true);
  const second = (await read()).automation;
  expect(second).toMatchObject({ calls: 2, corrections: 1, state: 'active' });
  expect((await command('stop', first.id)).status()).toBe(409);
  expect((await command('stop', second.id)).ok()).toBe(true);
  expect((await command('start', second.id)).ok()).toBe(true);
  expect((await read()).automation).toMatchObject({ state: 'limit', calls: 2, corrections: 1 });
  await instance.restart(2);
  expect((await room.history()).map((h) => h.state)).toEqual(['cancelled', 'cancelled']);
});

test('Automatik · sechs Aufrufe einschließlich Planung über Revisionen und konkurrierende Starts', async ({
  page,
}) => {
  const room = await setup(page, 0);
  const { lead, agent, chat, task, prepare } = room;
  const proposal = agentPreview.parse(
    await (
      await post(lead, chat + '/entries/' + task.id + '/preview', {
        revision: 1,
        profileId: agent.id,
        version: 1,
        sourceIds: [],
        propose: true,
      })
    ).json(),
  );
  const prepared = await prepare(proposal.id);
  await accepted(await start(lead, prepared, proposal.id, randomUUID()));
  const { read, save, change, command } = await approvedAutomation(room, 7);
  await change('enable');
  const preview = await room.preview();
  const manual = await prepare(preview);
  const [a, b] = await Promise.all([command('start'), start(lead, manual, preview, randomUUID())]);
  expect(a.ok()).toBe(true);
  expect([202, 409]).toContain(b.status());
  expect((await read()).automation.calls).toBe(6);
  expect(await room.history()).toHaveLength(6);
  await room.message('Inventar mit 40 Plätzen.', { kind: 'task', entryId: task.id, revision: 1 });
  expect((await room.history()).every((h) => h.state === 'blocked')).toBe(true);
  const planId = await save();
  expect((await change('start', { planId, expected: null })).ok()).toBe(true);
  expect((await read()).automation).toMatchObject({ state: 'limit', calls: 6 });
  await instance.restart(2);
  expect((await room.history()).every((h) => h.state === 'blocked')).toBe(true);
});

test('Automatik · unzureichendes Budget reserviert keinen Teilbetrag', async ({ page }) => {
  const room = await billingSetup(page);
  await room.price();
  await room.budget('instance', '10');
  await room.budget('project', '0.05');
  const { read, change, command } = await approvedAutomation(room);
  await change('enable');
  expect((await command('start')).ok()).toBe(true);
  expect((await read()).automation).toMatchObject({ state: 'budget', calls: 0 });
  expect((await room.report()).calls).toHaveLength(0);
  expect(await room.history()).toHaveLength(0);
});

test('Automatik · keine externe Übertragung, keine Übergabe nach Sitzungswiderruf oder Stopp', async ({
  page,
  request,
}) => {
  const room = await setup(page, 2, 'Atlas', 'only-an-e2e-fixture');
  const { base, lead, owner, history } = room;
  await login(request, owner.email, owner.password);
  const edit = (path: string, data: object) => lead.patch(api + path, { data, headers });
  expect(
    (
      await edit('billing/providers/openai', {
        validUntil: new Date(Date.now() + 86400000).toISOString(),
        inputRate: '2',
        cachedRate: '1',
        outputRate: '8',
      })
    ).ok(),
  ).toBe(true);
  expect((await edit(base + '/providers/openai', { enabled: true })).ok()).toBe(true);
  for (const scope of ['instance', 'project'])
    expect(
      (
        await edit(base + '/budgets', {
          scope,
          book: 'live',
          month: new Date().toISOString().slice(0, 7),
          limit: '1',
          perCall: '0.30',
        })
      ).ok(),
    ).toBe(true);
  expect(
    (
      await post(lead, base + '/agents', {
        name: 'Iris',
        lead: false,
        instructions: 'Prüfe.',
        provider: 'openai',
      })
    ).ok(),
  ).toBe(true);
  const { read, change, command, path, planId } = await approvedAutomation(room);
  expect((await read()).costs.map((c) => c.book)).toEqual(['simulation', 'live', 'live']);
  await change('enable');
  expect((await command('start')).ok()).toBe(true);
  await expect.poll(async () => (await history())[0]?.state, { timeout: 15000 }).toBe('succeeded');
  expect(await history()).toHaveLength(1);
  expect((await lead.post(origin + '/api/auth/sign-out', { headers, data: {} })).ok()).toBe(true);
  const result = (await history(request))[0]!;
  expect(
    (
      await post(request, path + '/release', {
        planId,
        confirm: true,
        key: 'build',
        jobId: result.jobId,
      })
    ).ok(),
  ).toBe(true);
  const info = planData.parse(await (await request.get(api + path)).json());
  expect(info.automation).toMatchObject({ state: 'access', calls: 1 });
  expect(await history(request)).toHaveLength(1);
});

test('Automatik · Projektstopp verhindert die Übergabe freigegebener Antworten mit Agentennamen', async ({
  page,
}) => {
  const room = await setup(page, 2, '@Atlas');
  const { change, command, read, path, planId } = await approvedAutomation(room);
  await change('enable');
  expect((await command('start')).ok()).toBe(true);
  await expect
    .poll(async () => (await room.history()).filter((j) => j.state === 'succeeded').length, {
      timeout: 15000,
    })
    .toBe(2);
  expect((await change('disable')).ok()).toBe(true);
  for (const { key, jobId } of (await read()).progress) {
    expect((await post(room.lead, path + '/release', { planId, key, jobId, confirm: true })).ok()).toBe(
      true,
    );
  }
  await change('enable');
  expect((await read()).automation).toMatchObject({ state: 'stopped', calls: 2 });
  expect(await room.history()).toHaveLength(2);
});

test('Eigener MCP-Server · Werkzeug verbinden und Festpreis nach Bestätigung buchen', async ({
  page,
}, info) => {
  const { lead, base, chat, task, agent, prepare, history } = await setup(
    page,
    1,
    'Atlas',
    '',
    false,
    false,
    true,
  );
  await page.goto('/settings/ai');
  await page.getByText('Server verbinden', { exact: true }).click();
  await page.getByLabel('Server-URL').fill('https://model.example.org/ai/text');
  await page.getByLabel(/Bearer-Token/).fill('test-token');
  await page.getByText('Werkzeuge abrufen').click();
  await page.getByLabel('Modell', { exact: true }).fill('demo');
  await page.getByLabel(/Festpreis pro Aufruf/).fill('0,01');
  await page.getByText(/Ich vertraue diesem Werkzeug/).click();
  await page.screenshot({ path: info.outputPath('custom-mcp.png') });
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText(/Eigener MCP-Server wurde gespeichert/)).toBeVisible();
  expect(await (await lead.get(api + 'integrations/' + base.split('/')[1])).text()).not.toContain(
    'test-token',
  );
  const profile = agentProfile.parse(
    await (
      await post(lead, base + '/agents', {
        provider: 'mcp',
        name: 'Nova',
        lead: false,
        instructions: agent.instructions,
      })
    ).json(),
  );
  const preview = agentPreview.parse(
    await (
      await post(lead, chat + '/entries/' + task.id + '/preview', {
        revision: 1,
        profileId: profile.id,
        version: 1,
        sourceIds: [],
      })
    ).json(),
  );
  expect(preview.quote.source).toContain('model.example.org');
  expect(units(preview.maximumCost)).toBe(units('0.01'));
  const plan = await prepare(preview.id);
  const send = () =>
    post(
      lead,
      'runs/' + plan.runId + '/steps/' + plan.stepId + '/start',
      {
        previewId: preview.id,
        attempt: 1,
        planVersion: plan.planVersion,
        publishToChannel: true,
        confirmProvider: 'mcp',
      },
      randomUUID(),
    );
  expect((await send()).status()).toBe(422);
  for (const scope of ['instance', 'project']) {
    const data = {
      scope,
      month: new Date().toISOString().slice(0, 7),
      book: 'live',
      limit: '1',
      perCall: '0.03',
    };
    expect((await lead.patch(api + base + '/budgets', { headers, data })).ok()).toBe(true);
  }
  expect((await send()).status()).toBe(202);
  await expect.poll(async () => (await history())[0]?.state).toBe('succeeded');
  const report = usage.parse(
    await (
      await lead.get(api + base + '/usage?book=live&provider=mcp&channelId=' + chat.split('/')[1])
    ).json(),
  );
  expect(units(report.calls[0]!.actual!)).toBe(units('0.01'));
  expect(report.calls[0]?.inputTokens).toBeNull();
});
