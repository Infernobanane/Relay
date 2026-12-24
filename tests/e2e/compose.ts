import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import assert from 'node:assert/strict';
import { challenge, sealCredentials, type CredentialPath } from '../../libs/contracts/credentials.ts';

// Exercise the Dockerfile and both listener ports on a disposable Compose project.
const cwd = mkdtempSync(join(tmpdir(), 'relay-compose-'));
const file = join(cwd, '.env');
const project = 'relay-check-' + randomUUID();
const configure = (...args: string[]) =>
  execFileSync(process.execPath, [resolve('infra/config.mjs'), ...args, '--no-print-token'], {
    cwd,
    stdio: 'inherit',
  });
const compose = (...args: string[]) =>
  execFileSync(
    'docker',
    [
      'compose',
      '--env-file',
      file,
      '-p',
      project,
      '-f',
      'compose.yaml',
      '-f',
      'infra/local.yaml',
      ...args,
    ],
    { stdio: 'inherit' },
  );
const account = { email: 'test@example.org', password: randomUUID() };
async function send(port: number, path: CredentialPath, data: object) {
  const origin = 'http://127.0.0.1:' + port;
  const ticket = challenge.parse(await (await fetch(origin + '/api/v1/identity/challenge')).json());
  const body = JSON.stringify(await sealCredentials(ticket, path, data));
  const reply = await fetch(origin + (path === 'setup' ? '/api/v1/' : '/api/') + path, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body,
  });
  assert.equal(reply.status, 201);
}
try {
  configure('4316');
  const token = parseEnv(readFileSync(file, 'utf8')).SETUP_TOKEN;
  assert.ok(token);
  compose('up', '--build', '-d', '--wait');
  compose('exec', '-T', 'relay-app', 'node', '-e', "if ('SETUP_TOKEN' in process.env) process.exit(1)");
  await send(4316, 'setup', { ...account, token, instance: 'Team', name: 'Test' });
  await send(4316, 'auth/sign-in/email', account);
  configure('--repair', '4580');
  compose('up', '--no-build', '-d', '--wait');
  await send(4580, 'auth/sign-in/email', account);
} finally {
  try {
    compose('down', '--volumes', '--rmi', 'local');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
