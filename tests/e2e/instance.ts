import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { Pool } from 'pg';
export const origin = 'http://localhost:4399';
const secret = () => randomBytes(32).toString('hex');
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

export class Instance {
  readonly code = secret();
  readonly name = 'relay-e2e-' + randomUUID();
  private media = '';
  private readonly password = secret();
  private readonly authSecret = secret();
  private process?: ChildProcess;
  private pool?: Pool;
  private database = '';
  async start() {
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
    await this.launch();
  }
  private connect() {
    const port = docker('port', this.name, '5432/tcp').split(':').at(-1);
    this.database = 'postgres://postgres:' + this.password + '@127.0.0.1:' + port + '/postgres';
    this.pool = new Pool({ connectionString: this.database });
  }
  private async launch() {
    for (let n = 0; n < 100; n++) {
      if (await this.pool?.query('select 1').catch(() => undefined)) break;
      await wait(200);
    }
    this.process = spawn(process.execPath, ['dist/server/apps/api/src/main.js'], {
      stdio: 'inherit',
      env: {
        ...process.env,
        PORT: '4399',
        PUBLIC_URL: origin,
        MEDIA_DIR: this.media,
        DATABASE_URL: this.database,
        BETTER_AUTH_SECRET: this.authSecret,
        SETUP_HASH: createHash('sha256').update(this.code).digest('hex'),
      },
    });
    for (let n = 0; n < 100; n++) {
      await wait(200);
      if (this.process.exitCode !== null) break;
      if ((await fetch(origin + '/api/health').catch(() => undefined))?.ok) return;
    }
    throw new Error('Testinstanz nicht bereit');
  }
  async expire(email: string) {
    await this.pool?.query('update invitations set "expiresAt"=now() where email=$1', [email]);
  }
  async expirePreview(id: string) {
    await this.pool?.query('update agent_previews set "expiresAt"=now() where id=$1', [id]);
  }
  private async halt() {
    if (this.process?.exitCode === null && this.process.signalCode === null) {
      const exited = once(this.process, 'exit');
      this.process.kill();
      await exited;
    }
    await this.pool?.end();
  }
  async restart() {
    await this.halt();
    docker('restart', this.name);
    this.connect();
    await this.launch();
  }
  async dispose() {
    await this.halt();
    docker('stop', this.name);
    rmSync(this.media, { recursive: true, force: true });
  }
}
