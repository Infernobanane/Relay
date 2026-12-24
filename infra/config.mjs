import { randomBytes, createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const origin = process.argv[2] ?? 'http://localhost:4316';
const url = new URL(origin);
if (url.origin !== origin || (url.protocol !== 'https:' && origin !== 'http://localhost:4316'))
  throw new Error('Bitte gib die HTTPS-Adresse ohne abschließenden Schrägstrich an.');
const random = () => randomBytes(32).toString('base64url');
const password = random(),
  code = random();
writeFileSync(
  '.env',
  [
    'PUBLIC_URL=' + origin,
    'BETTER_AUTH_SECRET=' + random(),
    'SETUP_HASH=' + createHash('sha256').update(code).digest('hex'),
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
console.log('Einmaliger Einrichtungscode für ' + origin + '/setup\n' + code);
