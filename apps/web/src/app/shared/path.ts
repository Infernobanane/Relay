// Angular routes are relative to the runtime <base>, including on a deep link.
export function appPath() {
  const prefix = new URL(document.baseURI).pathname;
  const path = location.pathname.startsWith(prefix)
    ? '/' + location.pathname.slice(prefix.length)
    : location.pathname;
  return path.replace(/\/$/, '') || '/';
}
