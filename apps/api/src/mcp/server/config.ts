import { env, address } from '../../config.ts';
import { createAuthority } from './auth.ts';

export let authority: ReturnType<typeof createAuthority> = null;
export let serverInfo: { issuer: string; resource: string } | null = null;
export function initializeAuthority() {
  authority = createAuthority(address.url, env.RELAY_MCP_ISSUER, env.RELAY_MCP_JWKS_BASE64);
  serverInfo = authority ? { issuer: authority.issuer, resource: authority.resource } : null;
}
