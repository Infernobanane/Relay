import { createPrivateKey, sign, createHash } from 'node:crypto';
import { z } from 'zod';
import {
  objectId,
  repository,
  branch,
  githubId,
  filePath,
  type FileSelection,
  type GithubPin,
  type FileRange,
} from '../../../../libs/contracts/github.ts';

type Options = { appId: string; privateKey: string };
type Target = { installationId: number; repository: string; repositoryId?: number };
const provider = 'https://api.github.com';
const maxBytes = 128 * 1024;
export class Unavailable extends Error {}
export class Rejected extends Error {}

function authentication(options: Options) {
  const key = createPrivateKey(Buffer.from(options.privateKey, 'base64'));
  if (!/^[1-9][0-9]{0,15}$/.test(options.appId) || key.asymmetricKeyType !== 'rsa')
    throw new Unavailable();
  const now = Math.floor(Date.now() / 1000);
  const encode = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const payload =
    encode({ alg: 'RS256', typ: 'JWT' }) +
    '.' +
    encode({ iat: now - 60, exp: now + 480, iss: options.appId });
  return payload + '.' + sign('RSA-SHA256', Buffer.from(payload), key).toString('base64url');
}
export function configured(options: Options) {
  try {
    return !!options.appId && !!options.privateKey && !!authentication(options);
  } catch {
    return false;
  }
}
async function json(response: Response, limit: number): Promise<unknown> {
  if (!response.ok) {
    if (
      response.status === 403 ||
      response.status === 404 ||
      response.status === 401 ||
      response.status === 422
    )
      throw new Rejected();
    throw new Unavailable();
  }
  if (!response.body || Number(response.headers.get('content-length')) > limit) throw new Rejected();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new Rejected();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
export function excerpt(bytes: Buffer, range: FileRange) {
  if (
    !bytes.length ||
    bytes.length > maxBytes ||
    range.from < 1 ||
    range.to < range.from ||
    range.to - range.from >= 160
  )
    throw new Rejected();
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Rejected();
  }
  // Refuse the entire file even when the requested lines omit a suspected secret.
  if (
    /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(text.replace(/[\t\n\r]/g, '')) ||
    /\r(?!\n)/.test(text) ||
    /-----BEGIN [^\n]*PRIVATE KEY-----|github_pat_|gh[pousr]_[a-z0-9]{16,}|AKIA[A-Z0-9]{16}|sk-(?:proj-|ant-)?[a-z0-9_-]{20,}|AIza[\w-]{25,}|(?:api[_-]?key|password|auth[_-]?token|secret|access[_-]?token)["']?\s*[:=]\s*["']?[^\s"']{4}/i.test(
      text,
    ) ||
    text.startsWith('version https://git-lfs.github.com/spec/')
  )
    throw new Rejected();
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (range.to > lines.length) throw new Rejected();
  const selected = lines.slice(range.from - 1, range.to).join('\n');
  if (!selected.trim() || Buffer.byteLength(selected) > 8192) throw new Rejected();
  return selected;
}

// No shared token, branch or file cache. Each operation is scoped to one repository.
export async function connect(
  options: Options,
  target: Target,
  transport: typeof fetch = globalThis.fetch,
  timeout = 8000,
) {
  const signal = AbortSignal.timeout(timeout);
  const installation = githubId.parse(target.installationId);
  const name = repository.parse(target.repository);
  const request = async (path: string, token: string, body?: object, limit = 512 * 1024) => {
    const result = await transport(provider + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Relay-ReadOnly',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal,
      redirect: 'error',
      cache: 'no-store',
    });
    return json(result, limit);
  };
  const auth = z
    .object({
      token: z.string().min(1),
      expires_at: z.iso.datetime(),
      permissions: z.record(z.string(), z.string()),
    })
    .parse(
      await request('/app/installations/' + installation + '/access_tokens', authentication(options), {
        permissions: { contents: 'read' },
        ...(target.repositoryId === undefined
          ? { repositories: [name.split('/')[1]] }
          : { repository_ids: [githubId.parse(target.repositoryId)] }),
      }),
    );
  if (
    Date.parse(auth.expires_at) <= Date.now() ||
    auth.permissions['contents'] !== 'read' ||
    Object.entries(auth.permissions).some(
      ([k, v]) => !['contents', 'metadata'].includes(k) || v !== 'read',
    )
  )
    throw new Rejected();
  const listing = z
    .object({
      total_count: z.literal(1),
      repositories: z.array(z.object({ id: githubId, full_name: repository })).length(1),
    })
    .parse(await request('/installation/repositories?per_page=2', auth.token));
  const repo = listing.repositories[0]!;
  if (
    repo.full_name.toLowerCase() !== name.toLowerCase() ||
    (target.repositoryId !== undefined && target.repositoryId !== repo.id)
  )
    throw new Rejected();
  const get = (path: string, limit?: number) =>
    request('/repos/' + name + '/git/' + path, auth.token, undefined, limit);
  async function head(requested: string) {
    const ref = 'heads/' + branch.parse(requested);
    const value = z
      .object({
        ref: z.literal('refs/' + ref),
        object: z.object({ type: z.literal('commit'), sha: objectId }),
      })
      .parse(await get('ref/' + ref));
    return value.object.sha;
  }
  async function resolve(requested: string, selection: FileSelection): Promise<GithubPin> {
    const commit = await head(requested);
    const record = z
      .object({ sha: z.literal(commit), tree: z.object({ sha: objectId }) })
      .parse(await get('commits/' + commit));
    const treeSchema = z.object({
      sha: objectId,
      truncated: z.literal(false),
      tree: z.array(
        z.object({
          path: z.string(),
          type: z.string(),
          mode: z.string(),
          sha: objectId,
          size: z.number().nullish(),
        }),
      ),
    });
    // Traverse non-recursive trees. The Contents endpoint can silently follow symlinks.
    const trees = new Map<string, z.infer<typeof treeSchema>['tree']>();
    const files: GithubPin['files'] = [];
    for (const range of selection.files) {
      const parts = filePath.parse(range.path).split('/');
      let current = record.tree.sha;
      for (const [index, part] of parts.entries()) {
        let entries = trees.get(current);
        if (!entries) {
          const tree = treeSchema.parse(await get('trees/' + current, 2 * 1024 * 1024));
          if (tree.sha !== current) throw new Rejected();
          entries = tree.tree;
          trees.set(current, entries);
        }
        const item = entries.find((e) => e.path === part);
        if (!item) throw new Rejected();
        if (index + 1 === parts.length) {
          if (
            item.type !== 'blob' ||
            !['100644', '100755'].includes(item.mode) ||
            !item.size ||
            item.size > maxBytes
          )
            throw new Rejected();
        } else if (item.type !== 'tree' || item.mode !== '040000') throw new Rejected();
        current = item.sha;
      }
      files.push({ ...range, blob: current });
    }
    return { ...selection, commit, files };
  }
  async function read(pin: GithubPin) {
    return Promise.all(
      pin.files.map(async ({ blob, ...range }) => {
        const sha = objectId.parse(blob);
        const file = z
          .object({
            sha: z.literal(sha),
            size: z.int().min(1).max(maxBytes),
            encoding: z.literal('base64'),
            content: z.string(),
          })
          .parse(await get('blobs/' + sha, 256 * 1024));
        const bytes = Buffer.from(file.content, 'base64');
        const hash = createHash(sha.length === 40 ? 'sha1' : 'sha256')
          .update('blob ' + bytes.length + '\0')
          .update(bytes)
          .digest('hex');
        if (file.size !== bytes.length || hash !== sha) throw new Rejected();
        return {
          id: range.path,
          kind: 'github' as const,
          body: excerpt(bytes, range),
          revision: null,
          file: { ...range, repository: name, commit: pin.commit },
        };
      }),
    );
  }
  return { repositoryId: repo.id, repository: repo.full_name, head, resolve, read };
}
