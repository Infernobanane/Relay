import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdir, readFile, rename, writeFile, unlink, lstat } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import { publicAddress } from '../../libs/contracts/address.mjs';
import { desktopPair, deviceReply, type DeviceEvent } from '../../libs/contracts/desktop.ts';
import { profile, secret, signIn, access, logout, type Profile } from './accounts.ts';
import { models, runTurn } from './chat.ts';
import { Tools } from './tools.ts';

const dir = join(homedir(), '.relay-desktop');
const accountFile = join(dir, 'accounts.json');
const lock = join(dir, 'desktop.lock');
const toolFile = join(dir, 'mcp.json');
const cli = process.argv.slice(2);
let hint = 'Prüfe die Installation und den Zugriff auf deinen Benutzerordner.';
async function load(path: string, initial: unknown): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return initial;
    throw error;
  }
}
async function save(state: Profile) {
  const temp = accountFile + '.' + secret();
  await writeFile(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
  await rename(temp, accountFile);
}
async function prompt(text: string) {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await input.question(text, { signal: stop.signal })).trim();
  } finally {
    input.close();
  }
}
async function account(state: Profile) {
  const active = state.accounts.find((a) => a.client === state.active);
  if (active?.credentials && !cli.includes('--login')) return active;
  let prior = active;
  if (state.accounts.length) {
    console.log('0 · Anderes ChatGPT-Konto');
    state.accounts.forEach((a, i) => console.log(i + 1 + ' · ' + a.label + ' · ' + a.client.slice(-6)));
    const choice = z.coerce
      .number()
      .int()
      .min(0)
      .max(state.accounts.length)
      .parse(await prompt('Konto wählen: '));
    prior = state.accounts[choice - 1];
  }
  hint = 'Anmeldung fehlgeschlagen. Prüfe, ob die ChatGPT-Plannutzung für dieses Konto freigegeben ist.';
  const signed = await signIn(state.host, prior, stop.signal);
  const known = state.accounts.find((a) => a.client === signed.client);
  if (known && known.subject !== signed.subject) throw new Error();
  state.accounts = state.accounts.filter((a) => a.client !== signed.client);
  state.accounts.push(signed);
  state.active = signed.client;
  await save(state);
  return signed;
}
async function main(state: Profile, tools: Tools, signal: AbortSignal) {
  if (cli.includes('--logout')) {
    const active = state.accounts.find((a) => a.client === state.active);
    if (active) await logout(active);
    state.links = state.links.filter((l) => l.account !== state.active);
    delete state.active;
    await save(state);
    console.log('Lokal abgemeldet. Trenne das Gerät auch in Relay unter KI-Verbindungen.');
    return;
  }
  hint = 'Aufruf: npm run desktop -- https://relay.example.org [--pair] [--login]';
  const raw = z
    .string()
    .min(1)
    .parse(cli.find((s) => !s.startsWith('--')));
  const endpoint = publicAddress(raw, Number(new URL(raw).port || 80));
  const headers = new Headers({ 'Content-Type': 'application/json', Origin: endpoint.origin });
  const cfId = process.env['RELAY_CF_ACCESS_CLIENT_ID'],
    cfSecret = process.env['RELAY_CF_ACCESS_CLIENT_SECRET'];
  if (cfId || cfSecret) {
    hint = 'Prüfe die Cloudflare-Zugangsdaten und RELAY_CF_ORIGIN für diesen Server.';
    if (!cfId || !cfSecret || endpoint.local || process.env['RELAY_CF_ORIGIN'] !== endpoint.origin)
      throw new Error();
    headers.set('CF-Access-Client-Id', cfId);
    headers.set('CF-Access-Client-Secret', cfSecret);
  }
  console.log('Relay Desktop · ' + endpoint.url);
  const user = await account(state);
  console.log('ChatGPT · ' + user.label + ' · ' + user.client.slice(-6));
  const getToken = () => access(user, () => save(state));
  hint = 'Modellliste nicht verfügbar. Versuche es mit --login und prüfe dein ChatGPT-Kontingent.';
  const available = await models(await getToken());
  hint = 'Prüfe die lokalen MCP-Server in ' + toolFile;
  signal.throwIfAborted();
  const actions = await tools.connect(await load(toolFile, { mcpServers: {} }), state.toolKey);
  const catalog = { models: available, tools: actions };
  console.log(
    available.length + ' Modelle · ' + actions.length + ' MCP-Werkzeuge · Konfiguration in ' + toolFile,
  );
  const post = async (path: string, data: unknown) => {
    const response = await fetch(endpoint.url + '/api/v1/desktop/' + path, {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      if (response.status === 401 || response.status === 403)
        hint = 'Zugriff verweigert. Prüfe Cloudflare Access und die Kopplung in Relay.';
      throw new Error('device');
    }
    return (await response.json()) as unknown;
  };
  const same = (l: Profile['links'][number]) => l.account === user.client && l.url === endpoint.url;
  let link = state.links.find(same);
  if (!link || cli.includes('--pair')) {
    hint = 'Kopplung fehlgeschlagen. Prüfe die Adresse, den Einmalcode und den Zugang zu Relay.';
    const pair = await prompt('Einmalcode aus Einstellungen → KI-Verbindungen für diesen Kanal: ');
    const [channelId, code] = pair.split('.');
    const token = secret();
    const data = desktopPair.parse({ channelId, code, token, ...catalog });
    z.object({ ok: z.literal(true) }).parse(await post('pair', data));
    link = { account: user.client, url: endpoint.url, secret: token };
    state.links = state.links.filter((l) => !same(l));
    state.links.push(link);
    await save(state);
  }
  headers.set('Authorization', 'Bearer ' + link.secret);
  const sync = async (event: DeviceEvent) => deviceReply.parse(await post('sync', event));
  hint =
    'Keine Verbindung zu Relay. Prüfe Server und Gerätekopplung. Für eine neue Kopplung starte mit --pair.';
  await sync({ type: 'hello', ...catalog });
  console.log('Verbunden. Wähle Modell und Werkzeuge in Relay. Mit Strg+C beenden.');
  while (!signal.aborted) {
    const job = await sync({ type: 'poll' });
    if (job.type === 'work') await runTurn(job, sync, getToken, tools, signal);
    else await wait(2500, undefined, { signal });
  }
}

const stop = new AbortController();
const tools = new Tools();
let locked = false;
try {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (
    !stat.isDirectory() ||
    (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0))
  ) {
    hint = 'Schütze deinen Benutzerordner .relay-desktop vor Schreibzugriff durch andere Benutzer.';
    throw new Error('permissions');
  }
  hint =
    'Relay Desktop läuft schon. Bei einem früheren Absturz prüfe zuerst den Prozess und entferne nur eine verwaiste Datei ' +
    lock;
  await writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
  locked = true;
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  hint = 'Lokale Kontodaten konnten nicht geladen werden.';
  const state = profile.parse(await load(accountFile, {}));
  await save(state);
  stop.signal.throwIfAborted();
  await main(state, tools, stop.signal);
} catch {
  if (!stop.signal.aborted) {
    console.error(hint);
    process.exitCode = 1;
  }
} finally {
  await tools.close();
  if (locked) await unlink(lock);
}
