// Loaded only in the isolated E2E child. No real network fallback.
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.RELAY_GITHUB_APP_ID = '8123';
process.env.RELAY_GITHUB_PRIVATE_KEY_BASE64 = Buffer.from(
  privateKey.export({ type: 'pkcs8', format: 'pem' }),
).toString('base64');
const commit = 'a'.repeat(40);
const tree = 'b'.repeat(40);
const nested = 'c'.repeat(40);
const bytes = Buffer.from('-- Nicht ausgewählt\nlocal slots = 30\nreturn slots\n-- Ende\n');
const sha = createHash('sha1')
  .update('blob ' + bytes.length + '\0')
  .update(bytes)
  .digest('hex');
const flag = process.env.MEDIA_DIR + '/github-state';
const response = (value) => Response.json(value);
const mockProvider = process.env.RELAY_OPENAI_API_KEY ? globalThis.fetch : undefined;
globalThis.fetch = async (target, init) => {
  const url = new URL(target);
  if (url.origin !== 'https://api.github.com') {
    if (mockProvider) return mockProvider(target, init);
    throw new Error('Unbekannter Dienst');
  }
  const mode = existsSync(flag) ? readFileSync(flag, 'utf8') : 'ok';
  if (mode === 'revoked') return new Response(null, { status: 404 });
  if (mode === 'offline') return new Response(null, { status: 503 });
  const path = url.pathname;
  if (path === '/app/installations/742/access_tokens') {
    const data = JSON.parse(init.body);
    if (
      (data.repository_ids?.[0] !== 23 && data.repositories?.[0] !== 'Spiel') ||
      data.permissions.contents !== 'read'
    )
      throw new Error('Ungültiger Umfang');
    return response({
      permissions: { contents: 'read', metadata: 'read' },
      expires_at: new Date(Date.now() + 300000).toISOString(),
      token: 'test-installation',
    });
  }
  if (init.headers.Authorization !== 'Bearer test-installation' || init.method !== 'GET')
    throw new Error('Ungültige Anfrage');
  if (path === '/installation/repositories')
    return response({ total_count: 1, repositories: [{ id: 23, full_name: 'Studio/Spiel' }] });
  const prefix = '/repos/Studio/Spiel/git/';
  if (path === prefix + 'ref/heads/main')
    return response({
      ref: 'refs/heads/main',
      object: { type: 'commit', sha: mode === 'changed' ? 'd'.repeat(40) : commit },
    });
  if (path === prefix + 'commits/' + commit) return response({ sha: commit, tree: { sha: tree } });
  if (path === prefix + 'trees/' + tree)
    return response({
      sha: tree,
      truncated: false,
      tree: [{ path: 'src', mode: '040000', type: 'tree', sha: nested }],
    });
  if (path === prefix + 'trees/' + nested)
    return response({
      sha: nested,
      truncated: false,
      tree: [{ path: 'Inventar.luau', mode: '100644', type: 'blob', sha, size: bytes.length }],
    });
  if (path === prefix + 'blobs/' + sha)
    return response({ sha, encoding: 'base64', size: bytes.length, content: bytes.toString('base64') });
  throw new Error('Unbekannter GitHub-Aufruf');
};
