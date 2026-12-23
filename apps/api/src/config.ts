import { resolve } from 'node:path';
import { z } from 'zod';

const config = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PUBLIC_URL: z.url().refine((value) => {
    const url = new URL(value);
    return (
      url.origin === value &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
    );
  }),
  BETTER_AUTH_SECRET: z.string().min(32),
  SETUP_HASH: z.string().regex(/^[a-f0-9]{64}$/),
  PORT: z.coerce.number().int().positive().max(65535).default(4317),
  MEDIA_DIR: z.string().default('media'),
});
const result = config.safeParse(process.env);
if (!result.success)
  throw new Error(
    'Konfiguration prüfen – ' + result.error.issues.map((i) => i.path.join('.')).join(', '),
  );
export const env = result.data;
export const mediaRoot = resolve(env.MEDIA_DIR);
