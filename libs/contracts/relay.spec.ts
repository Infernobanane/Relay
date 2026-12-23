import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { draft, invite, setup } from './relay.ts';
const base = { clientMessageId: randomUUID(), body: ' Inventar ' };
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
