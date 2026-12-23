import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Socket } from 'node:net';
import {
  agentContext,
  agentDraft,
  connectionInfo,
  previewRequest,
  testConnection,
} from '../../libs/contracts/agents.ts';
import { simulate } from '../../apps/api/src/providers/simulation.ts';
import { isPending, startStep, stopRun } from '../../libs/contracts/runs.ts';

const atlas = { name: 'Atlas', instructions: 'Plane.', lead: true };
const profile = { ...atlas, id: randomUUID(), version: 1, active: true, connection: testConnection };
const request = { profileId: profile.id, version: 1, revision: 1, sourceIds: [randomUUID()] };

await test('Profile und Vorschauen erlauben weder Zugangsdaten noch frei gesetzten Kontext', () => {
  assert.equal(connectionInfo.safeParse({ ...testConnection, secret: 'key' }).success, false);
  assert.equal(agentDraft.safeParse({ ...atlas, model: 'other' }).success, false);
  assert.equal(agentDraft.safeParse({ ...atlas, instructions: '   ' }).success, false);
  assert.equal(previewRequest.safeParse({ ...request, task: 'Anderer Auftrag' }).success, false);
  assert.equal(previewRequest.safeParse({ ...request, version: 0 }).success, false);
  assert.equal(
    previewRequest.safeParse({ ...request, sourceIds: Array.from({ length: 6 }, () => randomUUID()) })
      .success,
    false,
  );
  assert.equal(
    previewRequest.safeParse({ ...request, sourceIds: [...request.sourceIds, ...request.sourceIds] })
      .success,
    false,
  );
});

await test('Nur offene Aufrufe sperren einen neuen Versuch, der Start akzeptiert keine beliebigen Eingaben', () => {
  for (const state of ['queued', 'claimed', 'dispatching', 'stopping'] as const)
    assert.equal(isPending(state), true);
  for (const state of ['succeeded', 'cancelled', 'failed', 'blocked', 'uncertain'] as const)
    assert.equal(isPending(state), false);
  const draft = { previewId: randomUUID(), attempt: 1, planVersion: 1 };
  assert.equal(startStep.parse(draft).publishToChannel, false);
  assert.equal(startStep.parse({ ...draft, publishToChannel: true }).publishToChannel, true);
  assert.equal(startStep.safeParse({ ...draft, publishToChannel: 'true' }).success, false);
  assert.equal(startStep.safeParse({ ...draft, attempt: 0 }).success, false);
  assert.equal(startStep.safeParse({ ...draft, model: 'other' }).success, false);
  assert.equal(stopRun.safeParse({}).success, false);
});

await test('Lokaler Testanbieter bleibt auch beim Abbruch ohne Netzwerk', async (t) => {
  const unexpected = (): never => {
    throw new Error('Netzwerkzugriff');
  };
  const fetch = t.mock.method(globalThis, 'fetch', unexpected);
  const connect = t.mock.method(Socket.prototype, 'connect', unexpected);
  const input = agentContext.parse({
    profile,
    entryId: randomUUID(),
    task: 'Inventar',
    revision: 1,
    sources: [
      {
        id: randomUUID(),
        kind: 'message',
        body: '30 Plätze',
        revision: null,
      },
    ],
  });
  const result = await simulate(input);
  assert.equal(result.usage?.inputCharacters, 23);
  assert.deepEqual(await simulate(input, 'delay'), result);
  assert.equal((await simulate(input, 'missing-usage')).usage, null);
  await assert.rejects(simulate(input, 'failure'), /Simulierter Anbieterfehler/);
  const controller = new AbortController();
  const pending = simulate(input, 'queued', controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(connect.mock.callCount(), 0);
});
