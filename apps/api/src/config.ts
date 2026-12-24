import { resolve } from 'node:path';
import { z } from 'zod';

const config = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PUBLIC_URL: z
    .string()
    .trim()
    .default('')
    .refine((v) => {
      if (!v) return true;
      if (!URL.canParse(v)) return false;
      const u = new URL(v);
      return (
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash &&
        u.pathname === '/' &&
        (u.protocol === 'https:' ||
          (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)))
      );
    }),
  BETTER_AUTH_SECRET: z.string().min(32),
  SETUP_HASH: z.string().regex(/^[a-f0-9]{64}$/),
  PORT: z.coerce.number().int().positive().max(65535).default(4316),
  MEDIA_DIR: z.string().default('media'),
  RELAY_OPENAI_API_KEY: z.string().trim().default(''),
  RELAY_ANTHROPIC_API_KEY: z.string().trim().default(''),
  RELAY_GEMINI_API_KEY: z.string().trim().default(''),
  RELAY_MCP_ISSUER: z.string().trim().default(''),
  RELAY_MCP_JWKS_BASE64: z.string().trim().default(''),
  RELAY_MCP_DEMO: z.enum(['true', 'false']).default('false'),
  RELAY_MCP_URL: z.string().trim().default(''),
  RELAY_MCP_TOKEN: z.string().trim().default(''),
  RELAY_GITHUB_APP_ID: z.string().trim().default(''),
  RELAY_GITHUB_PRIVATE_KEY_BASE64: z.string().trim().default(''),
  RUN_WORKERS: z.coerce.number().int().min(0).max(2).default(2),
});
const result = config.safeParse(process.env);
if (!result.success)
  throw new Error(
    'Konfiguration prüfen – ' + result.error.issues.map((i) => i.path.join('.')).join(', '),
  );
export const env = result.data;
// The local listener and browser share a port. A TLS proxy may publish a
// completely different origin. Never derive trusted origins from request headers.
const origin = new URL(env.PUBLIC_URL || 'http://localhost');
const local = origin.protocol === 'http:';
if (local) origin.port = String(env.PORT);
env.PUBLIC_URL = origin.origin;
export const trustedOrigins = local
  ? ['localhost', '127.0.0.1'].map((host) => new URL('http://' + host + ':' + env.PORT).origin)
  : [env.PUBLIC_URL];
export const mediaRoot = resolve(env.MEDIA_DIR);
