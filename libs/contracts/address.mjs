// Keep this module runnable by the setup CLI without TypeScript support or npm install.
const loopbacks = ['localhost', '127.0.0.1', '[::1]'];

/**
 * @param {string} raw Public URL including any mount path, or empty for local setup.
 * @param {number} port Internal HTTP port.
 */
export function publicAddress(raw, port) {
  const value = raw.trim();
  if (
    value &&
    (!/^https?:\/\//i.test(value) || /[\s\\?#*]/.test(value) || /\/\.{1,2}(?:\/|$)/.test(value))
  )
    throw new Error('Ungültige PUBLIC_URL.');
  const url = new URL(value || 'http://localhost');
  const local = url.protocol === 'http:' && loopbacks.includes(url.hostname);
  const prefix = url.pathname.replace(/\/$/, '');
  if (
    (!local && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.hostname.includes('%') ||
    !/^(?:\/[a-zA-Z0-9_-]+)*$/.test(prefix) ||
    /^\/(?:api|setup|login|invite|settings|mcp)(?:\/|$)/i.test(prefix)
  )
    throw new Error(
      'PUBLIC_URL muss eine HTTPS-Adresse oder eine lokale HTTP-Adresse sein. Als Unterpfad eignen sich z. B. /team oder /apps/relay.',
    );
  if (local) url.port = String(port);
  const origins = local
    ? loopbacks.map((host) => new URL('http://' + host + ':' + port).origin)
    : [url.origin];
  return { url: url.origin + prefix, origin: url.origin, origins, prefix, local };
}

/**
 * @param {string | undefined} value
 * @returns {value is string}
 */
export function secureOrigin(value) {
  if (!value?.startsWith('https://') || !URL.canParse(value)) return false;
  try {
    return publicAddress(value, 0).origin === value;
  } catch {
    return false;
  }
}
