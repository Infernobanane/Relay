import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { generateOpenAI } from '../../apps/api/src/providers/openai.ts';
import { generateAnthropic } from '../../apps/api/src/providers/anthropic.ts';
import { generateGemini } from '../../apps/api/src/providers/gemini.ts';
import { liveProvider, catalog, connection, type LiveProvider } from '../../libs/contracts/providers.ts';
import { agentProfile, type AgentContext } from '../../libs/contracts/agents.ts';
import type { Quote } from '../../libs/contracts/billing.ts';

const adapters = { openai: generateOpenAI, anthropic: generateAnthropic, gemini: generateGemini };
const fixtures = {
  openai: {
    prefix: 'https://api.openai.com/v1/responses',
    count: '/input_tokens',
    generate: '',
    tokens: { input_tokens: 100 },
    id: 'resp_unit',
    result: {
      id: 'resp_unit',
      object: 'response',
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Antwort', annotations: [] }],
        },
      ],
      usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 40 } },
    },
  },
  anthropic: {
    prefix: 'https://api.anthropic.com/v1/messages',
    count: '/count_tokens',
    generate: '',
    tokens: { input_tokens: 100 },
    id: 'msg_unit',
    result: {
      id: 'msg_unit',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Antwort' }],
      usage: {
        input_tokens: 60,
        cache_read_input_tokens: 40,
        cache_creation_input_tokens: 0,
        output_tokens: 20,
      },
    },
  },
  gemini: {
    prefix: 'https://generativelanguage.googleapis.com/v1beta/models/' + catalog.gemini.model,
    count: ':countTokens',
    generate: ':generateContent',
    tokens: { totalTokens: 100 },
    id: 'gemini_unit',
    result: {
      responseId: 'gemini_unit',
      candidates: [
        {
          finishReason: 'STOP',
          content: { parts: [{ thought: true, text: 'Intern' }, { text: 'Antwort' }] },
        },
      ],
      usageMetadata: {
        promptTokenCount: 100,
        cachedContentTokenCount: 40,
        candidatesTokenCount: 15,
        thoughtsTokenCount: 5,
        totalTokenCount: 120,
      },
    },
  },
};

async function run(
  key: LiveProvider,
  opts: {
    status?: number;
    reply?: object;
    allow?: boolean;
    maxInput?: number;
    stop?: AbortSignal;
    other?: boolean;
  } = {},
) {
  const fixture = fixtures[key];
  const ctx: AgentContext = {
    profile: agentProfile.parse({
      id: randomUUID(),
      version: 1,
      active: true,
      name: 'Privater Name',
      instructions: 'Prüfe.',
      lead: true,
      connection: connection(key),
    }),
    task: 'Auftrag',
    entryId: randomUUID(),
    revision: 1,
    sources: [{ id: randomUUID(), body: 'Textquelle', revision: null, kind: 'message' }],
  };
  const q: Quote = {
    priceId: randomUUID(),
    book: 'live',
    provider: opts.other ? 'simulation' : key,
    model: catalog[key].model,
    currency: 'USD',
    validUntil: null,
    source: 'Test',
    maxInput: opts.maxInput ?? 1000,
    maxOutput: 1024,
    inputRate: '2',
    outputRate: '8',
    cachedRate: '1',
    maximumCost: '0.010192',
  };
  const calls: { url: string; body: string; redirect?: string }[] = [];
  const transport: typeof fetch = (url, init) => {
    const body = init?.body;
    if (typeof body !== 'string') throw new Error('Text erwartet');
    calls.push({
      url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      body,
      redirect: init?.redirect,
    });
    if (calls.length === 1) return Promise.resolve(Response.json(fixture.tokens));
    if (opts.status === 0) throw new Error('Privater Fehler');
    return Promise.resolve(
      opts.status
        ? Response.json({ error: { message: 'Privater Fehler' } }, { status: opts.status })
        : Response.json(opts.reply ?? fixture.result),
    );
  };
  const result = await adapters[key](
    'test-credential',
    ctx,
    q,
    opts.stop ?? new AbortController().signal,
    () => Promise.resolve(opts.allow ?? true),
    transport,
  );
  return { result, calls };
}
for (const key of liveProvider.options) {
  const fixture = fixtures[key];
  await test(key + ' · Eingabe, Kosten, Textausgabe und Zugriff', async () => {
    const { result, calls } = await run(key);
    assert.deepEqual(
      calls.map((c) => c.url),
      [fixture.prefix + fixture.count, fixture.prefix + fixture.generate],
    );
    for (const c of calls) {
      assert.equal(c.redirect, 'error');
      assert.match(c.body, /Auftrag/);
      assert.match(c.body, /Prüfe\./);
      assert.match(c.body, /Textquelle/);
      assert.doesNotMatch(c.body, /Privater Name|test-credential|profileId|sourceIds|tools":\[/);
    }
    assert.match(calls[1]!.body, /1024/);
    assert.equal(result.output?.text, 'Antwort');
    assert.deepEqual(result.outcome, { input: 100, output: 20, cached: 40, providerId: fixture.id });
    for (const opt of [
      { allow: false },
      { maxInput: 99 },
      { stop: AbortSignal.abort() },
      { other: true },
    ]) {
      const answer = await run(key, opt);
      assert.equal(answer.calls.length, opt.stop || opt.other ? 0 : 1);
      assert.equal(answer.result.outcome, 'release');
    }
  });
  await test(key + ' · Ablehnung, unbekannter Verbrauch und keine Wiederholung', async () => {
    for (const status of [400, 401, 403, 429, 500, 0]) {
      const { result, calls } = await run(key, { status });
      assert.equal(result.outcome, status === 0 || status === 500 ? 'unknown' : 'release');
      assert.equal(calls.length, 2);
      assert.equal(result.output, undefined);
      assert.doesNotMatch(JSON.stringify(result), /Privater Fehler/);
    }
    const incomplete = await run(key, {
      reply: { ...fixture.result, usage: null, usageMetadata: null },
    });
    assert.equal(incomplete.result.outcome, 'unknown');
    assert.equal(incomplete.result.unresolvedId, fixture.id);
    const empty = await run(key, {
      reply: { ...fixture.result, output: [], content: [], candidates: [] },
    });
    assert.equal(empty.result.output, undefined);
    assert.equal(typeof empty.result.outcome, 'object');
  });
}
await test('Gemini · Sicherheitssperren und widersprüchliche Zähler', async () => {
  for (const item of [
    { promptFeedback: { blockReason: 'SAFETY' } },
    { candidates: [{ finishReason: 'SAFETY' }] },
  ]) {
    const { result } = await run('gemini', { reply: { ...fixtures.gemini.result, ...item } });
    assert.equal(result.reason, 'gemini_safety');
    assert.equal(result.output, undefined);
    assert.equal(typeof result.outcome, 'object');
  }
  const { result } = await run('gemini', {
    reply: {
      ...fixtures.gemini.result,
      usageMetadata: { promptTokenCount: 100, totalTokenCount: 101, candidatesTokenCount: 99 },
    },
  });
  assert.equal(result.outcome, 'unknown');
});
await test('Anthropic · Abbruch, Werkzeuge und unangekündigte Cache-Erstellung', async () => {
  for (const item of [
    { stop_reason: 'max_tokens' },
    { content: [{ type: 'tool_use' }] },
    { stop_reason: 'refusal' },
  ]) {
    const { result } = await run('anthropic', { reply: { ...fixtures.anthropic.result, ...item } });
    assert.equal(result.output, undefined);
    assert.equal(typeof result.outcome, 'object');
  }
  const { result } = await run('anthropic', {
    reply: {
      ...fixtures.anthropic.result,
      usage: { ...fixtures.anthropic.result.usage, cache_creation_input_tokens: 5 },
    },
  });
  assert.equal(result.outcome, 'unknown');
});
