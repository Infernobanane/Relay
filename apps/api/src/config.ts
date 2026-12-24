import { publicAddress, secureOrigin } from '../../../libs/contracts/address.mjs';
import { resolve } from 'node:path';
import { z } from 'zod';

const config = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PUBLIC_URL: z.string().trim().default(''),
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
// An explicit setting always wins. Only an unconfigured, empty database may
// accept a public HTTPS origin with the owner's encrypted setup submission.
export let address = publicAddress(env.PUBLIC_URL, env.PORT);
export let canBind = false;
export function loadAddress(settings?: { setupOrigin: string | null }) {
  canBind = !settings && !env.PUBLIC_URL && !env.RELAY_MCP_ISSUER;
  if (!env.PUBLIC_URL && settings?.setupOrigin) {
    if (!secureOrigin(settings.setupOrigin)) throw new Error('Gespeicherte Herkunft ist ungültig.');
    address = publicAddress(settings.setupOrigin, env.PORT);
  }
}
export const mediaRoot = resolve(env.MEDIA_DIR);
