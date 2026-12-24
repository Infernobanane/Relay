import { publicAddress, secureOrigin } from '../../libs/contracts/address.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';

void test('Port und Einrichtungscode migrieren ohne bestehende Geheimnisse zu ersetzen', (t) => {
  const cwd = mkdtempSync(resolve(tmpdir(), 'relay-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = resolve(cwd, '.env');
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [resolve('infra/config.mjs'), ...args], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  const read = () => parseEnv(readFileSync(file, 'utf8'));
  const output = run('4490');
  const first = read();
  assert.equal(first.PORT, '4490');
  assert.equal(first.PUBLIC_URL, '');
  assert.ok(first.SETUP_TOKEN && output.includes(first.SETUP_TOKEN));
  assert.ok(run('--token').includes(first.SETUP_TOKEN));
  assert.ok(!run('--repair', '--no-print-token').includes(first.SETUP_TOKEN));
  assert.throws(() => run('4491'));
  const legacy = readFileSync(file, 'utf8')
    .replace(/^SETUP_TOKEN=.*$/m, '')
    .replace('PUBLIC_URL=', 'PUBLIC_URL=http://localhost:4317');
  writeFileSync(file, legacy + '# meine Konfiguration\n');
  const repaired = run('--repair', '4316');
  const updated = read();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(updated.PORT, '4316');
  assert.equal(updated.PUBLIC_URL, 'http://localhost:4316');
  assert.ok(updated.SETUP_TOKEN && updated.SETUP_TOKEN !== first.SETUP_TOKEN);
  assert.ok(repaired.includes(updated.SETUP_TOKEN));
  assert.ok(updated.SETUP_HASH === createHash('sha256').update(updated.SETUP_TOKEN).digest('hex'));
  assert.ok(
    first.BETTER_AUTH_SECRET === updated.BETTER_AUTH_SECRET &&
      first.POSTGRES_PASSWORD === updated.POSTGRES_PASSWORD,
  );
  assert.ok(readFileSync(file, 'utf8').includes('# meine Konfiguration'));
  run('--repair', 'https://relay.example.org:8443/', '4512');
  run('--repair', '4567');
  assert.equal(read().PUBLIC_URL, 'https://relay.example.org:8443');
  assert.equal(read().PORT, '4567');
  assert.ok(read().SETUP_TOKEN === updated.SETUP_TOKEN);
  for (const invalid of ['65536', '0', 'http://remote.example.org', 'https://relay.example.org/setup'])
    assert.throws(() => run('--repair', invalid));
  assert.equal(read().PORT, '4567');
  run('--repair', 'https://relay.example.org/apps/team/');
  assert.equal(read().PUBLIC_URL, 'https://relay.example.org/apps/team');
});

void test('Öffentliche Herkunft, URL-Pfad und interner Port bleiben unabhängig', () => {
  const route = publicAddress('https://Relay.Example.org:8443/apps/team/', 4316);
  assert.deepEqual(route.origins, ['https://relay.example.org:8443']);
  assert.equal(route.prefix, '/apps/team');
  assert.ok(secureOrigin(route.origin));
  assert.ok(!secureOrigin(route.url));
  assert.ok(!secureOrigin('null'));
  assert.ok(!secureOrigin('http://127.0.0.1:4316'));
  assert.ok(publicAddress('', 4316).origins.includes('http://127.0.0.1:4316'));
  for (const raw of [
    'https://*.example.org',
    'https://relay.example.org/?a',
    'https://user@example.org',
    'https://example.org/a/../b',
    'https://example.org/a%2Fb',
    'https://example.org/api',
    'https://example.org//x',
    'http://example.org',
  ])
    assert.throws(() => publicAddress(raw, 4316));
});
