import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, randomUUID } from 'node:crypto';
import { branch, filePath, fileSelection, repository } from '../../libs/contracts/github.ts';
import { connect, excerpt, Rejected } from '../../apps/api/src/github/client.ts';

const range = { path: 'Start.luau', from: 1, to: 1 };
void test('GitHub · nur eindeutige relative Textpfade und begrenzte Bereiche', () => {
  assert.ok(filePath.safeParse('src/Start.server.luau').success);
  for (const path of [
    '../test.ts',
    'dir/./test.js',
    'src//test.md',
    '/src/test.lua',
    'a\\b.ts',
    'x%2fy.txt',
    'x\n.ts',
    '.env',
    'scripts/.env.json',
    'secrets/token.json',
    'id_rsa.txt',
    'config.ts',
    'private-key.txt',
    'image.png',
    'file.js?ref=dev',
    'src/*',
    'abc/'.repeat(8) + 'a.ts',
  ]) {
    assert.equal(filePath.safeParse(path).success, false, path);
  }
  assert.equal(branch.safeParse('heads/../test').success, false);
  assert.equal(repository.safeParse('https://github.com/Test/Spiel').success, false);
  const valid = { bindingId: randomUUID(), version: 1, files: [range] };
  assert.ok(fileSelection.safeParse(valid).success);
  for (const files of [
    [range, range],
    [{ ...range, to: 161 }],
    [{ ...range, from: 0 }],
    [{ ...range, from: 3 }],
    [{ ...range, blob: 'a'.repeat(40) }],
  ]) {
    assert.equal(fileSelection.safeParse({ ...valid, files }).success, false);
  }
});
void test('GitHub · UTF-8 und Einrückung erhalten, unsichere und übergroße Dateien vollständig verweigern', () => {
  assert.equal(excerpt(Buffer.from('  Grüße\r\nZwei\n'), range), '  Grüße');
  for (const data of [
    'A\0B',
    'A\rB',
    'a'.repeat(8193),
    'OK\n' + 'a'.repeat(131072),
    'OK\n-----BEGIN PRIVATE KEY-----',
    'OK\napi_key="TESTVALUE"',
    'version https://git-lfs.github.com/spec/v1',
    'OK\nghp_' + 'x'.repeat(32),
    '  ',
  ]) {
    assert.throws(() => excerpt(Buffer.from(data), range), Rejected);
  }
  assert.throws(() => excerpt(Buffer.from([0xff]), range), Rejected);
  assert.throws(() => excerpt(Buffer.from('OK\n'), { ...range, to: 2 }), Rejected);
});

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const options = {
  appId: '45',
  privateKey: Buffer.from(keys.privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
};
const target = { installationId: 17, repositoryId: 89, repository: 'RelayTest/Spiel' };
const commit = 'a'.repeat(40),
  tree = 'b'.repeat(40);
const data = ['Start', 'Ende'].map((name) => {
  const bytes = Buffer.from('  ' + name + '\n');
  const sha = createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex');
  return { sha, path: name + '.luau', size: bytes.length, content: bytes.toString('base64') };
});
const selection = {
  bindingId: randomUUID(),
  version: 1,
  files: data.map(({ path }) => ({ ...range, path })),
};

function mock(change = '') {
  let heads = 0;
  const transport: typeof fetch = (url, init) => {
    assert.equal(init?.redirect, 'error');
    const path = new URL(url instanceof Request ? url.url : url);
    assert.equal(path.origin, 'https://api.github.com');
    const send = (value: unknown) => Promise.resolve(Response.json(value));
    if (path.pathname === '/app/installations/17/access_tokens') {
      assert.equal(init.method, 'POST');
      assert.equal(
        init.body,
        JSON.stringify({ permissions: { contents: 'read' }, repository_ids: [89] }),
      );
      if (change === 'revoked') return Promise.resolve(new Response(null, { status: 404 }));
      return send({
        permissions: { contents: change === 'write' ? 'write' : 'read' },
        token: 'scoped',
        expires_at: new Date(Date.now() + 60000).toISOString(),
      });
    }
    assert.equal(init.method, 'GET');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer scoped');
    if (path.pathname === '/installation/repositories')
      return send({
        total_count: 1,
        repositories: [{ id: change === 'identity' ? 20 : 89, full_name: target.repository }],
      });
    const prefix = '/repos/RelayTest/Spiel/git/';
    if (path.pathname === prefix + 'ref/heads/main')
      return send({
        ref: 'refs/heads/main',
        object: { type: 'commit', sha: heads++ ? 'c'.repeat(40) : commit },
      });
    if (path.pathname === prefix + 'commits/' + commit)
      return send({ sha: commit, tree: { sha: tree } });
    if (path.pathname === prefix + 'trees/' + tree)
      return send({
        sha: tree,
        truncated: change === 'truncated',
        tree: data.map(({ path, sha, size }) => ({
          path,
          sha,
          type: change === 'submodule' ? 'commit' : 'blob',
          mode: change === 'submodule' ? '160000' : change === 'link' ? '120000' : '100644',
          size: change === 'size' ? 131073 : size,
        })),
      });
    const file = data.find((f) => path.pathname === prefix + 'blobs/' + f.sha);
    if (file)
      return send({
        ...file,
        encoding: 'base64',
        content: change === 'mismatch' ? Buffer.alloc(file.size).toString('base64') : file.content,
      });
    throw new Error('Unbekannter Abruf');
  };
  return { transport, heads: () => heads };
}
void test('GitHub · beide Dateien bleiben bei einem Branch-Wechsel am geprüften Commit', async () => {
  const api = mock();
  const remote = await connect(options, target, api.transport);
  const pin = await remote.resolve('main', selection);
  assert.equal(pin.commit, commit);
  assert.equal(api.heads(), 1);
  assert.notEqual(await remote.head('main'), commit);
  const sources = await remote.read(pin);
  assert.deepEqual(
    sources.map((s) => s.body),
    ['  Start', '  Ende'],
  );
  assert.ok(sources.every((s) => s.file.commit === commit));
  assert.equal(api.heads(), 2);
});
void test('GitHub · keine Daten bei falscher Installation, manipulierten Blobs oder unsicherem Dateityp', async () => {
  for (const mode of ['revoked', 'identity', 'write'])
    await assert.rejects(connect(options, target, mock(mode).transport), Rejected);
  for (const mode of ['truncated', 'size', 'link', 'submodule']) {
    const remote = await connect(options, target, mock(mode).transport);
    await assert.rejects(remote.resolve('main', selection));
  }
  const remote = await connect(options, target, mock('mismatch').transport);
  await assert.rejects(remote.read(await remote.resolve('main', selection)), Rejected);
});
