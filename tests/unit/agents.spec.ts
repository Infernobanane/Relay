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

await test('Lokaler Testanbieter bleibt in allen vier Szenarien ohne Netzwerk', async (t) => {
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
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(connect.mock.callCount(), 0);
});
