import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { generateOpenAI } from '../../apps/api/src/providers/openai.ts';
import { openAIConnection, type AgentContext } from '../../libs/contracts/agents.ts';
import { cost, type Quote } from '../../libs/contracts/billing.ts';

const context: AgentContext = {
  profile: {
    name: 'Atlas',
    version: 1,
    lead: true,
    active: true,
    id: randomUUID(),
    connection: openAIConnection,
    instructions: 'Plane.',
  },
  task: 'Auftrag',
  entryId: randomUUID(),
  revision: 1,
  sources: [{ body: 'Quelle', kind: 'message', revision: null, id: randomUUID() }],
};
const quote: Quote = {
  priceId: randomUUID(),
  book: 'live',
  provider: 'openai',
  model: openAIConnection.model,
  currency: 'USD',
  validUntil: null,
  source: 'Test',
  maxInput: 1000,
  maxOutput: 1024,
  inputRate: '2',
  outputRate: '8',
  cachedRate: '1',
  maximumCost: '0.010192',
};
const response = (text: string, usage: unknown) =>
  Response.json({
    id: 'resp_unit',
    object: 'response',
    status: 'completed',
    output: [
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] },
    ],
    usage,
  });
const meter = { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 40 } };

function invoke(
  reply: () => Response,
  allow = true,
  count = 100,
  signal = new AbortController().signal,
  selected: AgentContext = context,
  tariff: Quote = quote,
) {
  const calls: { url: string; body: unknown; redirect: unknown }[] = [];
  const transport: typeof fetch = (url, init) => {
    if (typeof init?.body !== 'string') throw new Error('Text erwartet');
    calls.push({
      url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      body: JSON.parse(init.body) as unknown,
      redirect: init?.redirect,
    });
    return Promise.resolve(
      calls.length === 1
        ? Response.json({ object: 'response.input_tokens', input_tokens: count })
        : reply(),
    );
  };
  return {
    calls,
    result: generateOpenAI(
      'test-fixture',
      selected,
      tariff,
      signal,
      () => Promise.resolve(allow),
      transport,
    ),
  };
}
await test('OpenAI · Nur ausgewählte Texte, ein begrenzter Aufruf und Cache-Anteil', async () => {
  const { calls, result } = invoke(() => response('Fertig', meter));
  const answer = await result;
  assert.equal(answer.output?.text, 'Fertig');
  assert.deepEqual(answer.outcome, { input: 100, output: 20, cached: 40, providerId: 'resp_unit' });
  assert.equal(cost(quote, 100, 20, 40), '0.00032');
  assert.throws(() => cost(quote, 100, 20, 101));
  const request = {
    input: JSON.stringify({ task: 'Auftrag', sources: ['Quelle'] }),
    instructions: 'Plane.',
    model: openAIConnection.model,
  };
  const url = 'https://api.openai.com/v1/responses';
  assert.deepEqual(calls, [
    { url: url + '/input_tokens', body: request, redirect: 'error' },
    {
      url,
      body: {
        ...request,
        max_output_tokens: 1024,
        store: false,
        truncation: 'disabled',
        service_tier: 'default',
      },
      redirect: 'error',
    },
  ]);
});
await test('OpenAI · Tokenzählung und Generierung verwenden exakt das bestätigte Profilmodell', async () => {
  const model = 'gpt-fixture';
  const selected: AgentContext = {
    ...context,
    profile: { ...context.profile, connection: { ...openAIConnection, model } },
  };
  const mismatch = invoke(() => response('Fertig', meter), true, 100, undefined, selected);
  assert.equal((await mismatch.result).outcome, 'release');
  assert.equal(mismatch.calls.length, 0);
  const match = invoke(() => response('Fertig', meter), true, 100, undefined, selected, {
    ...quote,
    model,
  });
  assert.equal((await match.result).output?.text, 'Fertig');
  assert.equal(match.calls.length, 2);
  for (const call of match.calls) assert.partialDeepStrictEqual(call.body, { model });
});

await test('OpenAI · Abbruch und zu hohe Tokenzahl verhindern die Generierung', async () => {
  for (const [allow, count] of [
    [false, 100],
    [true, 1001],
    [true, 0],
  ] as const) {
    const { calls, result } = invoke(() => response('Fertig', meter), allow, count);
    assert.equal((await result).outcome, 'release');
    assert.equal(calls.length, 1);
  }
  const stopped = invoke(() => response('Fertig', meter), true, 100, AbortSignal.abort());
  assert.equal((await stopped.result).outcome, 'release');
  assert.equal(stopped.calls.length, 0);
});
await test('OpenAI · Ablehnung, Drosselung und Netzfehler ohne automatische Wiederholung oder Fehlertext', async () => {
  for (const status of [401, 403, 429, 500, 0]) {
    const { calls, result } = invoke(() => {
      if (!status) throw new Error('Nicht ausgeben');
      return Response.json({ error: { message: 'Nicht ausgeben' } }, { status });
    });
    const answer = await result;
    assert.equal(answer.outcome, !status || status === 500 ? 'unknown' : 'release');
    assert.equal(
      answer.reason,
      status === 429
        ? 'openai_throttled'
        : status === 403 || status === 401
          ? 'openai_credentials'
          : 'openai_unavailable',
    );
    assert.equal(calls.length, 2);
    assert.ok(!JSON.stringify(answer).includes('Nicht ausgeben'));
  }
});
await test('OpenAI · Leere Antwort mit Verbrauch und fehlende Nutzungsdaten', async () => {
  const empty = await invoke(() => response(' ', meter)).result;
  assert.equal(empty.output, undefined);
  assert.deepEqual(empty.outcome, { input: 100, output: 20, cached: 40, providerId: 'resp_unit' });
  const incomplete = await invoke(() => response('Text', null)).result;
  assert.equal(incomplete.outcome, 'unknown');
  assert.equal(incomplete.unresolvedId, 'resp_unit');
});
