import * as z from 'zod/v4';
import { id, revision } from './relay.ts';

export const githubId = z.number().int().positive().safe();
export const repository = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/)
  .refine((s) => !s.endsWith('.') && !s.includes('..'));
const segment = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
function safeSegments(value: string) {
  const parts = value.split('/');
  return (
    !value.includes('..') &&
    parts.every((p) => segment.test(p) && !p.endsWith('.') && !p.endsWith('.lock'))
  );
}
export const branch = z.string().min(1).max(120).refine(safeSegments);
export const filePath = z
  .string()
  .min(1)
  .max(240)
  .refine((path) => {
    if (!safeSegments(path) || path.split('/').length > 8) return false;
    if (
      /(?:^|[/._-])(?:env|secrets?|credentials?|tokens?|passwords?|auth|id_rsa|id_ed25519|id_ecdsa|id_dsa|apikeys?|keys?|keystores?|certificates?|pem|pfx|p12|oauth|service[_-]?account|authdata|private|kubeconfig|config|settings)(?:[/._-]|$)/i.test(
        path,
      )
    )
      return false;
    return /\.(?:luau?|tsx?|jsx?|mjs|cjs|py|go|rs|java|cs|cpp|h|css|scss|html|md|txt|json)$/i.test(path);
  });
const paths = z
  .array(filePath)
  .max(20)
  .refine((v) => new Set(v).size === v.length);
export const createBinding = z.strictObject({
  installationId: githubId,
  repository,
  branch,
  paths: paths.refine((p) => p.length > 0),
  external: z.boolean(),
});
export const restrictBinding = z.strictObject({ version: revision, paths, external: z.boolean() });
export const binding = restrictBinding.extend({ id, repository, branch });
export type Binding = z.infer<typeof binding>;
export const githubStatus = z.object({
  configured: z.boolean(),
  bindings: z.array(binding),
  unavailable: z.array(z.object({ id, version: revision })),
});
export type GithubStatus = z.infer<typeof githubStatus>;
export const objectId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const range = z
  .strictObject({ path: filePath, from: z.int().min(1).max(131072), to: z.int().min(1).max(131072) })
  .refine((r) => r.to >= r.from && r.to - r.from < 160);
export type FileRange = z.infer<typeof range>;
export const fileSelection = z
  .strictObject({ bindingId: id, version: revision, files: z.array(range).min(1).max(3) })
  .refine((s) => new Set(s.files.map((f) => f.path)).size === s.files.length);
export type FileSelection = z.infer<typeof fileSelection>;
export type GithubPin = {
  bindingId: string;
  version: number;
  commit: string;
  files: (FileRange & { blob: string })[];
};
export const reference = range.safeExtend({ repository, commit: objectId });
export const references = z.object({
  state: z.enum(['current', 'changed', 'unknown']),
  checkedAt: z.iso.datetime().nullable(),
  files: z.array(reference),
});
export type References = z.infer<typeof references>;
