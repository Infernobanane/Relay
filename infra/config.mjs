import { randomBytes, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { parseEnv } from 'node:util';

const args = process.argv.slice(2);
const repair = args[0] === '--repair';
if (repair) args.shift();
const old = repair ? readFileSync('.env', 'utf8') : '';
const existing = parseEnv(old);
const supplied = args.find((a) => !/^\d+$/.test(a));
const number = args.find((a) => /^\d+$/.test(a));
if (args.length > Number(!!supplied) + Number(!!number))
  throw new Error('Erwartet werden eine Adresse und optional ein Port.');
const raw = supplied ?? existing.PUBLIC_URL?.trim() ?? '';
const url = new URL(raw || 'http://localhost');
const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
if (
  (!local && url.protocol !== 'https:') ||
  url.username ||
  url.password ||
  url.pathname !== '/' ||
  url.hash ||
  url.search
)
  throw new Error('Bitte gib die öffentliche HTTPS-Adresse oder eine lokale HTTP-Adresse ohne Pfad an.');
const port = Number(
  number ?? (supplied && local ? url.port || 80 : existing.PORT || process.env.PORT || 4316),
);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('PORT muss zwischen 1 und 65535 liegen.');
if (local) url.port = String(port);
const origin = url.origin;
const random = () => randomBytes(32).toString('base64url');
const code = existing.SETUP_TOKEN || random();
const values = {
  PORT: String(port),
  PUBLIC_URL: local ? '' : origin,
  SETUP_TOKEN: code,
  SETUP_HASH: createHash('sha256').update(code).digest('hex'),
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
      '# Lokaler Zugriff über PORT. Hinter einem Proxy hier die öffentliche HTTPS-Adresse eintragen.',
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
console.log(
  'Einrichtung unter ' + origin + '/setup · Den einmaligen Code findest du in .env unter SETUP_TOKEN.',
);
