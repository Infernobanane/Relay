import { env, address } from '../../config.ts';
import { createAuthority } from './auth.ts';
import { verifyBuiltin } from './oauth.ts';
export const builtin = !env.RELAY_MCP_ISSUER && !env.RELAY_MCP_JWKS_BASE64;
export let authority: ReturnType<typeof createAuthority> = null;
export let serverInfo: { issuer: string; resource: string; builtin: boolean } | null = null;
export function initializeAuthority() {
  authority = createAuthority(address.url, env.RELAY_MCP_ISSUER, env.RELAY_MCP_JWKS_BASE64) ?? {
    issuer: address.url,
    resource: address.url + '/mcp',
    verify: verifyBuiltin,
  };
  serverInfo = authority ? { issuer: authority.issuer, resource: authority.resource, builtin } : null;
}
