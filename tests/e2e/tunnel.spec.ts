import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { request } from 'node:http';
import { connect } from 'node:net';
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { channel, project, state } from '../../libs/contracts/relay.ts';
import { Instance, origin, payload } from './instance.ts';

for (const mode of ['fest', 'automatisch', 'Unterpfad', 'falsche Domain'] as const) {
  test(
    'HTTPS-Tunnel · ' + mode + ' mit Access-Weiterleitung, sicherer Sitzung und WebSocket',
    async ({ browser }, info) => {
      const prefix = mode === 'Unterpfad' ? '/apps/relay' : '';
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
        // A login gateway redirects the top-level navigation, then forwards
        // the browser's unchanged Origin to an internal HTTP host.
        if (req.url === '/edge-login') {
          res
            .writeHead(302, {
              Location: prefix ? prefix + '/setup/' : '/setup',
              'Set-Cookie': 'edge=accepted; Path=/; Secure; HttpOnly',
            })
            .end();
          return;
        }
        if (!req.headers.cookie?.includes('edge=accepted')) {
          res.writeHead(302, { Location: '/edge-login' }).end();
          return;
        }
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
      const root = base + prefix + '/';
      instance.publicUrl =
        mode === 'falsche Domain' ? 'https://parent.invalid' : mode === 'automatisch' ? '' : root;
      const context = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: root });
      try {
        await instance.start();
        const response = await context.request.post(origin + prefix + '/api/v1/setup', {
          data: {},
          headers: {
            Origin: 'https://other.invalid',
            'Sec-Fetch-Site': 'cross-site',
            'X-Forwarded-Host': 'other.invalid',
            'X-Forwarded-Proto': 'https',
          },
        });
        expect(response.status()).toBe(403);
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        await page.goto('setup');
        if (mode === 'falsche Domain') {
          await expect(page.getByRole('alert')).toContainText('https://parent.invalid');
          await expect(page.locator('code')).toHaveText('PUBLIC_URL=' + base);
          await expect(page.locator('input[name=token]')).toHaveCount(0);
          expect(
            (
              await context.request.post('api/v1/setup', {
                headers: { Origin: base, 'Sec-Fetch-Site': 'same-origin' },
                data: {},
              })
            ).status(),
          ).toBe(403);
          return;
        }
        await expect(page.getByRole('heading', { name: 'Instanz einrichten' })).toBeVisible();
        if (mode === 'automatisch') {
          await expect(page.getByText(base, { exact: true })).toBeVisible();
          const headers = { Origin: base, 'Sec-Fetch-Site': 'same-origin' };
          for (const [bindOrigin, token] of [
            ['https://other.invalid', instance.code],
            [base, randomUUID()],
          ]) {
            const data = await payload(context.request, 'setup', {
              bindOrigin,
              token,
              instance: 'Invalid',
              name: 'Test',
              email: 'test@example.org',
              password: randomUUID(),
            });
            expect((await context.request.post('api/v1/setup', { headers, data })).status()).toBe(403);
          }
          expect(
            state.parse(await (await context.request.get('api/v1/state')).json()).routing.canBind,
          ).toBe(true);
          await page.screenshot({ path: info.outputPath('setup-tunnel.png') });
          await page.setViewportSize({ width: 360, height: 800 });
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            360,
          );
          await page.screenshot({ path: info.outputPath('setup-mobil.png'), fullPage: true });
        }
        for (const [name, value] of Object.entries({
          name: 'Jana',
          instance: 'Studio Nord',
          email: 'jana@example.org',
          password: randomUUID(),
          token: instance.code,
        }))
          await page.locator('input[name="' + name + '"]').fill(value);
        await page.locator('form button.submit').click();
        await page.waitForURL(root);
        expect((await context.cookies()).some((c) => c.name !== 'edge' && c.httpOnly && c.secure)).toBe(
          true,
        );
        const metadata = await context.request.get(
          base + '/.well-known/oauth-protected-resource' + prefix + '/mcp',
        );
        expect(await metadata.json()).toMatchObject({
          resource: root + 'mcp',
          authorization_servers: [base + prefix],
        });
        const issuer = await context.request.get(
          base + '/.well-known/oauth-authorization-server' + prefix,
        );
        expect(await issuer.json()).toMatchObject({
          issuer: base + prefix,
          token_endpoint: root + 'oauth/token',
        });
        if (mode === 'automatisch') await instance.restart();
        const settings = state.parse(await (await context.request.get('api/v1/state')).json());
        expect(settings.user?.email).toBe('jana@example.org');
        expect(settings.routing).toEqual({ url: base + prefix, origins: [base], canBind: false });
        expect(
          (
            await context.request.post('api/v1/setup', {
              headers: { Origin: 'https://other.invalid', 'Sec-Fetch-Site': 'same-origin' },
              data: {},
            })
          ).status(),
        ).toBe(403);
        const room = project.parse(
          await (
            await context.request.post('api/v1/projects', {
              headers: { Origin: base },
              data: { name: 'Test' },
            })
          ).json(),
        );
        const [main] = channel
          .array()
          .parse(await (await context.request.get('api/v1/projects/' + room.id + '/channels')).json());
        const invitation = await context.request.post('api/v1/projects/' + room.id + '/invitations', {
          headers: { Origin: base },
          data: { email: 'team@example.org', role: 'developer' },
        });
        expect(((await invitation.json()) as { url: string }).url.startsWith(root + 'invite#')).toBe(
          true,
        );
        await page.goto('settings/members');
        await expect(page.getByRole('button', { name: 'Link erstellen' })).toBeVisible();
        const event = await page.evaluate(
          (channelId) =>
            new Promise<string>((resolve) => {
              const socket = new WebSocket(
                new URL('api/v1/live/' + channelId, document.baseURI).href.replace(/^https:/, 'wss:'),
              );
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
    },
  );
}
