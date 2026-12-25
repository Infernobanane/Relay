import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { Pool } from 'pg';
import type { APIRequestContext } from '@playwright/test';
import { credentialPath, challenge, sealCredentials } from '../../libs/contracts/credentials.ts';
export async function payload(client: APIRequestContext, path: string, data: unknown) {
  const purpose = credentialPath.safeParse(path);
  if (!purpose.success) return data;
  const ticket = challenge.parse(await (await client.get(origin + '/api/v1/identity/challenge')).json());
  return sealCredentials(ticket, purpose.data, data);
}
export const origin = 'http://localhost:4399';
const secret = () => randomBytes(32).toString('hex');
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

export class Instance {
  publicUrl = origin;
  mockOpenAI = '';
  mockGithub = false;
  mockModel = false;
  mcpDemo = false;
  mcpIssuer = '';
  mcpKeys = '';
  githubState(state: 'ok' | 'revoked' | 'offline' | 'changed') {
    writeFileSync(this.media + '/github-state', state);
  }
  readonly code = secret();
  readonly name = 'relay-e2e-' + randomUUID();
  private media = '';
  private readonly password = secret();
  private readonly authSecret = secret();
  private process?: ChildProcess;
  private pool?: Pool;
  private database = '';
  async start(workers = 2) {
    this.media = mkdtempSync('test-results/media-');
    docker(
      'run',
      '--rm',
      '--name',
      this.name,
      '-e',
      'POSTGRES_PASSWORD=' + this.password,
      '-d',
      '-p',
      '127.0.0.1::5432',
      'postgres:17-alpine',
    );
    this.connect();
    await this.launch(workers);
  }
  private connect() {
    const port = docker('port', this.name, '5432/tcp').split(':').at(-1);
    this.database = 'postgres://postgres:' + this.password + '@127.0.0.1:' + port + '/postgres';
    this.pool = new Pool({ connectionString: this.database });
  }
  private async launch(workers: number) {
    for (let n = 0; n < 100; n++) {
      if (await this.pool?.query('select 1').catch(() => undefined)) break;
      await wait(200);
    }
    this.process = spawn(
      process.execPath,
      [
        ...(this.mockOpenAI ? ['--import', './tests/e2e/mock-openai.mjs'] : []),
        ...(this.mockModel ? ['--import', './tests/e2e/mock-model.mjs'] : []),
        ...(this.mockGithub ? ['--import', './tests/e2e/mock-github.mjs'] : []),
        'dist/server/apps/api/src/main.js',
      ],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          RELAY_OPENAI_API_KEY: this.mockOpenAI,
          RELAY_MCP_ISSUER: this.mcpIssuer,
          RELAY_MCP_JWKS_BASE64: this.mcpKeys,
          RELAY_MCP_DEMO: this.mcpDemo ? 'true' : 'false',
          RELAY_MCP_URL: '',
          RELAY_MCP_TOKEN: '',
          RELAY_GITHUB_APP_ID: '',
          RELAY_GITHUB_PRIVATE_KEY_BASE64: '',
          RELAY_ANTHROPIC_API_KEY: this.mockOpenAI ? 'test-anthropic' : '',
          RELAY_GEMINI_API_KEY: this.mockOpenAI ? 'test-gemini' : '',
          PORT: '4399',
          RUN_WORKERS: String(workers),
          PUBLIC_URL: this.publicUrl,
          MEDIA_DIR: this.media,
          DATABASE_URL: this.database,
          BETTER_AUTH_SECRET: this.authSecret,
          SETUP_HASH: createHash('sha256').update(this.code).digest('hex'),
        },
      },
    );
    for (let n = 0; n < 100; n++) {
      await wait(200);
      if (this.process.exitCode !== null) break;
      if ((await fetch(origin + '/api/health').catch(() => undefined))?.ok) return;
    }
    throw new Error('Testinstanz nicht bereit');
  }
  async storedCredential(key: string) {
    const row = await this.pool?.query<{ ciphertext: string }>(
      'select ciphertext from integration_secrets where key=$1',
      [key],
    );
    return row?.rows[0]?.ciphertext;
  }
  async expire(email: string) {
    await this.pool?.query('update invitations set "expiresAt"=now() where email=$1', [email]);
  }
  async expireTool(id: string) {
    await this.pool?.query('update tool_calls set "expiresAt"=now() where id=$1', [id]);
  }
  async toolErased(id: string) {
    const row = await this.pool?.query<{ erased: boolean }>(
      'select body is null as erased from tool_calls where id=$1',
      [id],
    );
    return row?.rows[0]?.erased;
  }
  async expirePreview(id: string) {
    await this.pool?.query('update agent_previews set "expiresAt"=now() where id=$1', [id]);
  }
  async seedSpend(amount: string) {
    await this.pool?.query(
      "update budget_periods set spent=$1 where book='simulation' and scope not like 'task:%'",
      [amount],
    );
  }
  async expirePrice() {
    await this.pool?.query('update price_versions set "validUntil"=now() where book=\'simulation\'');
  }
  async moveBillingMonth(month: string) {
    await this.pool?.query("update budget_periods set month=$1 where book='simulation'", [month]);
    await this.pool?.query("update budget_reservations set month=$1 where book='simulation'", [month]);
  }
  private async halt() {
    if (this.process?.exitCode === null && this.process.signalCode === null) {
      const exited = once(this.process, 'exit');
      this.process.kill();
      await exited;
    }
    await this.pool?.end();
  }
  async expireLease(id: string, claimed = false) {
    if (!this.pool) throw new Error('Datenbank fehlt');
    await this.pool.query(
      claimed
        ? 'update jobs set state=\'claimed\', "leaseId"=gen_random_uuid(), "leaseUntil"=now() where id=$1 and state=\'queued\''
        : 'update jobs set "leaseUntil"=now() where id=$1',
      [id],
    );
  }
  async events(id: string) {
    if (!this.pool) throw new Error('Datenbank fehlt');
    const result = await this.pool.query<{ reason: string }>(
      'select reason from audit_events where "jobId"=$1 order by "createdAt"',
      [id],
    );
    return result.rows.map((row) => row.reason);
  }
  async restart(workers = 2) {
    await this.halt();
    docker('restart', this.name);
    this.connect();
    await this.launch(workers);
  }
  async dispose() {
    await this.halt();
    docker('stop', this.name);
    rmSync(this.media, { recursive: true, force: true });
  }
}
