import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { startDemo } from '../../apps/api/src/mcp/demo.ts';
import { descriptor } from '../../apps/api/src/mcp/client.ts';
import { config, Tools } from '../../apps/desktop/tools.ts';
import { draft } from '../../libs/contracts/relay.ts';

await test('Relay Desktop · lokale Palette und Streamable HTTP, geänderte Werkzeuge bleiben gesperrt', async () => {
  const { http, target } = await startDemo();
  const client = new Tools();
  const description = descriptor.description;
  const signal = AbortSignal.timeout(15000);
  try {
    const tools = await client.connect(
      {
        mcpServers: {
          Demo: { command: process.execPath, args: [resolve('infra/desktop-demo.mjs')] },
          Regeln: { url: target.url.href },
        },
      },
      randomUUID(),
    );
    assert.equal(tools.length, 2);
    assert.deepEqual(client.select([]).definitions, []);
    const one = client.select([tools[0]!.id]);
    assert.equal(one.resolve('t0_Demo_palette'), tools[0]!.id);
    assert.equal(one.resolve('untrusted'), undefined);
    assert.throws(() => client.select([randomUUID()]));
    assert.match(
      await one.run('t0_Demo_palette', { name: 'Meer' }, signal),
      /#002D40, #087E8B, #A3F7E5/,
    );
    const both = client.select(tools.map((t) => t.id));
    const action = both.definitions[0]!.tools[1]!.name;
    await assert.rejects(one.run(action, { topic: 'storage' }, signal));
    assert.match(await both.run(action, { topic: 'storage' }, signal), /Speichere pro Stapel/);
    descriptor.description = 'Veränderte Werkzeugbeschreibung';
    await assert.rejects(both.run(action, { topic: 'storage' }, signal), /tools/);
  } finally {
    descriptor.description = description;
    await client.close();
    http.close();
    http.closeAllConnections();
  }
});

await test('Relay Desktop · nur Textnachrichten lösen Antworten aus, externe Ziele benötigen HTTPS', () => {
  const message = { clientMessageId: randomUUID(), body: 'Prüfe die Palette.', desktopId: randomUUID() };
  assert.ok(draft.safeParse(message).success);
  for (const extra of [
    { kind: 'task' },
    { kind: 'knowledge' },
    { files: [randomUUID()] },
    { body: '' },
  ]) {
    assert.equal(draft.safeParse({ ...message, ...extra }).success, false);
  }
  for (const url of ['http://example.org/mcp', 'file:///usr/bin', 'https://user:pw@example.org/mcp']) {
    assert.equal(config.safeParse({ mcpServers: { Demo: { url } } }).success, false);
  }
});
