import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { request } from 'node:http';
import { connect } from 'node:net';
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { channel, project } from '../../libs/contracts/relay.ts';
import { Instance, origin } from './instance.ts';

test('HTTPS-Tunnel · öffentliche Herkunft, sichere Cookies und WebSocket bei internem HTTP', async ({
  browser,
}) => {
  const dir = mkdtempSync('test-results/tls-');
  const key = dir + '/key.pem',
    cert = dir + '/cert.pem';
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  );
  const proxy = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const headers = {
      ...req.headers,
      'x-forwarded-proto': 'https',
      'x-forwarded-for': '127.0.0.1',
      host: new URL(origin).host,
    };
    const upstream = request(origin + (req.url ?? '/'), { method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  proxy.on('upgrade', (req, socket, head) => {
    const upstream = connect(Number(new URL(origin).port), '127.0.0.1', () => {
      upstream.write(
        'GET ' +
          req.url +
          ' HTTP/1.1\r\n' +
          Object.entries(req.headers)
            .map(([k, v]) => k + ': ' + String(v))
            .join('\r\n') +
          '\r\n\r\n',
      );
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const address = proxy.address();
  if (!address || typeof address === 'string') throw new Error('Proxy-Port fehlt');
  const base = 'https://127.0.0.1:' + address.port;
  const instance = new Instance();
  instance.publicUrl = base + '/';
  const context = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: base });
  try {
    await instance.start();
    const response = await context.request.post(origin + '/api/v1/setup', {
      data: {},
      headers: { Origin: origin, 'X-Forwarded-Host': new URL(base).host, 'X-Forwarded-Proto': 'https' },
    });
    expect(response.status()).toBe(403);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.goto('/setup');
    for (const [name, value] of Object.entries({
      name: 'Jana',
      instance: 'Studio Nord',
      email: 'jana@example.org',
      password: randomUUID(),
      token: instance.code,
    }))
      await page.locator('input[name="' + name + '"]').fill(value);
    await page.locator('form button.submit').click();
    await page.waitForURL(base + '/');
    expect((await context.cookies()).some((c) => c.httpOnly && c.secure)).toBe(true);
    const room = project.parse(
      await (
        await context.request.post('/api/v1/projects', {
          headers: { Origin: base },
          data: { name: 'Test' },
        })
      ).json(),
    );
    const [main] = channel
      .array()
      .parse(await (await context.request.get('/api/v1/projects/' + room.id + '/channels')).json());
    const event = await page.evaluate(
      (channelId) =>
        new Promise<string>((resolve) => {
          const socket = new WebSocket('wss://' + location.host + '/api/v1/live/' + channelId);
          socket.onmessage = (e) => {
            resolve(String(e.data));
            socket.close();
          };
          socket.onerror = () => resolve('error');
          setTimeout(() => resolve('timeout'), 5000);
        }),
      main!.id,
    );
    expect(event).toBe('refresh');
  } finally {
    await context.close();
    proxy.close();
    proxy.closeAllConnections();
    await instance.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
