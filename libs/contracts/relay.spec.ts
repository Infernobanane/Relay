import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { draft, invite, message, setup } from './relay.ts';
const base = { clientMessageId: randomUUID(), body: ' Inventar ' };
await test('Nur der Server kann Herkunft und Aufruf einer Nachricht setzen', () => {
  for (const extra of [
    { origin: 'human' },
    { origin: 'agent' },
    { origin: 'mcp' },
    { chatLinkId: randomUUID() },
    { jobId: randomUUID() },
    { agent: {} },
    { author: 'Atlas' },
    { authorId: randomUUID() },
  ])
    assert.equal(draft.safeParse({ ...base, ...extra }).success, false);
  const plain = {
    id: randomUUID(),
    position: 1,
    body: 'Text',
    author: 'Atlas',
    authorId: randomUUID(),
    files: [],
    createdAt: new Date().toISOString(),
    kind: null,
    entryId: null,
    revision: null,
    origin: 'human',
    agent: null,
  };
  assert.equal(message.safeParse(plain).success, true);
  assert.equal(message.safeParse({ ...plain, origin: 'agent' }).success, false);
  assert.equal(message.safeParse({ ...plain, agent: { jobId: randomUUID() } }).success, false);
});
await test('Nachrichten akzeptieren höchstens sechs verschiedene Anhänge', () => {
  const files = Array.from({ length: 6 }, () => randomUUID());
  assert.equal(draft.parse({ ...base, files }).body, 'Inventar');
  assert.equal(draft.safeParse({ ...base, files: [...files, randomUUID()] }).success, false);
  assert.equal(draft.safeParse({ ...base, files: [files[0], files[0]] }).success, false);
  assert.equal(draft.safeParse({ ...base, body: '  ' }).success, false);
});
await test('Änderungen brauchen einen Auftrag und eine positive Revision', () => {
  const change = { ...base, kind: 'task', entryId: randomUUID() };
  assert.equal(draft.safeParse(change).success, false);
  assert.equal(draft.safeParse({ ...change, revision: 0 }).success, false);
  assert.equal(draft.safeParse({ ...change, revision: 1 }).success, true);
});
await test('Einladungen verleihen keine Instanzrechte', () => {
  const data = { email: 'Team@example.org', role: 'developer' };
  assert.equal(invite.parse(data).email, 'team@example.org');
  assert.equal(invite.safeParse({ ...data, role: 'owner' }).success, false);
  assert.equal(
    setup.safeParse({
      name: 'Test',
      instance: 'Team',
      email: data.email,
      token: randomUUID(),
      password: 'kurz',
    }).success,
    false,
  );
});
