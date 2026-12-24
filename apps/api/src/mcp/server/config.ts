import { env } from '../../config.ts';
import { createAuthority } from './auth.ts';

export const authority = createAuthority(
  env.PUBLIC_URL,
  env.RELAY_MCP_ISSUER,
  env.RELAY_MCP_JWKS_BASE64,
);
export const serverInfo = authority ? { issuer: authority.issuer, resource: authority.resource } : null;
