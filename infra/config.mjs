import { randomBytes, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { publicAddress } from '../libs/contracts/address.mjs';

const printToken = !process.argv.includes('--no-print-token');
const args = process.argv.slice(2).filter((arg) => arg !== '--no-print-token');
const hash = (code) => createHash('sha256').update(code).digest('hex');
const show = (code) => console.log('Einrichtungscode (SETUP_TOKEN) · ' + code);
if (args[0] === '--token') {
  const { SETUP_TOKEN, SETUP_HASH } = parseEnv(readFileSync('.env', 'utf8'));
  if (!SETUP_TOKEN || hash(SETUP_TOKEN) !== SETUP_HASH)
    throw new Error(
      'Kein passender Einrichtungscode in .env. Vor der ersten Einrichtung npm run config:repair verwenden.',
    );
  show(SETUP_TOKEN);
  process.exit(0);
}
const repair = args[0] === '--repair';
if (repair) args.shift();
const old = repair ? readFileSync('.env', 'utf8') : '';
const existing = parseEnv(old);
const supplied = args.find((a) => !/^\d+$/.test(a));
const number = args.find((a) => /^\d+$/.test(a));
if (args.length > Number(!!supplied) + Number(!!number))
  throw new Error('Erwartet werden eine Adresse und optional ein Port.');
const raw = supplied ?? existing.PUBLIC_URL?.trim() ?? process.env.PUBLIC_URL?.trim() ?? '';
const suppliedUrl = supplied ? new URL(supplied) : undefined;
const port = Number(
  number ??
    (suppliedUrl?.protocol === 'http:'
      ? suppliedUrl.port || 80
      : existing.PORT || process.env.PORT || 4316),
);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('PORT muss zwischen 1 und 65535 liegen.');
const address = publicAddress(raw, port);
const random = () => randomBytes(32).toString('base64url');
const code = existing.SETUP_TOKEN || random();
const values = {
  PORT: String(port),
  PUBLIC_URL: raw ? address.url : '',
  SETUP_TOKEN: code,
  SETUP_HASH: hash(code),
};
if (repair) {
  if (!existing.POSTGRES_PASSWORD || !existing.BETTER_AUTH_SECRET)
    throw new Error('Keine vollständige Relay-Konfiguration. Die Datei bleibt unverändert.');
  let content = old;
  for (const [key, value] of Object.entries(values)) {
    const line = key + '=' + value;
    const pattern = new RegExp('^[ \\t]*(?:export[ \\t]+)?' + key + '[ \\t]*=.*$', 'gm');
    if (pattern.test(content)) content = content.replace(pattern, () => line);
    else content += (content.endsWith('\n') ? '' : '\n') + line + '\n';
  }
  const temp = '.env.' + random();
  writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
  renameSync(temp, '.env');
} else {
  const password = random();
  writeFileSync(
    '.env',
    [
      '# Optional die vollständige öffentliche HTTPS-Adresse einschließlich Unterpfad eintragen.',
      ...Object.entries(values).map(([k, v]) => k + '=' + v),
      'BETTER_AUTH_SECRET=' + random(),
      'POSTGRES_PASSWORD=' + password,
      'RELAY_OPENAI_API_KEY=',
      'RELAY_ANTHROPIC_API_KEY=',
      'RELAY_GEMINI_API_KEY=',
      'RELAY_MCP_ISSUER=',
      'RELAY_MCP_JWKS_BASE64=',
      'RELAY_MCP_DEMO=false',
      'RELAY_MCP_URL=',
      'RELAY_MCP_TOKEN=',
      'RELAY_GITHUB_APP_ID=',
      'RELAY_GITHUB_PRIVATE_KEY_BASE64=',
      'DATABASE_URL=postgres://relay:' + password + '@127.0.0.1:5437/relay',
      '',
    ].join('\n'),
    { mode: 0o600, flag: 'wx' },
  );
}
console.log('Einrichtung unter ' + address.url + '/setup');
if (!values.PUBLIC_URL)
  console.log(
    'Bei leerer PUBLIC_URL kannst du eine neue Instanz auch über die öffentliche HTTPS-Adresse einrichten.',
  );
if (printToken) show(code);
console.log('Der Code steht in .env. Behandle ihn wie ein Passwort.');
