import { test, expect } from '@playwright/test';
import { Instance, origin, payload } from './instance.ts';
import { randomUUID } from 'node:crypto';

test('Einrichtung und Anmeldung verschlüsseln die Zugangsdaten und prüfen Herkunft und Einmalcode', async ({
  page,
}) => {
  const instance = new Instance();
  await instance.start();
  try {
    const client = page.request;
    const setup = origin + '/api/v1/setup';
    const login = origin + '/api/auth/sign-in/email';
    const headers = { Origin: origin };
    const password = randomUUID();
    const data = {
      name: 'Jana',
      instance: 'Studio Nord',
      email: 'jana@example.org',
      token: instance.code,
      password,
    };
    const wrong = await client.post(setup, { headers: { Origin: 'http://localhost:4398' }, data: {} });
    expect(wrong.status()).toBe(403);
    expect(await wrong.json()).toMatchObject({ code: 'ORIGIN_MISMATCH' });
    expect((await client.post(setup, { headers, data })).status()).toBe(400);
    expect(
      (await client.post(login, { headers, data: await payload(client, 'setup', data) })).status(),
    ).toBe(400);
    const requests: string[] = [];
    page.on('request', (req) => {
      if ([setup, login].includes(req.url())) requests.push(req.postData() ?? '');
    });
    await page.goto('/setup');
    for (const [name, value] of Object.entries(data))
      await page.locator('input[name="' + name + '"]').fill(value);
    const code = page.locator('input[name=token]');
    const pass = page.locator('input[name=password]');
    await expect(code).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'Einrichtungscode anzeigen' }).click();
    await expect(code).toHaveAttribute('type', 'text');
    await expect(pass).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'Einrichtungscode ausblenden' }).click();
    await page.getByRole('button', { name: 'Passwort anzeigen' }).click();
    await expect(code).toHaveAttribute('type', 'password');
    await expect(pass).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Passwort ausblenden' }).click();
    expect(requests.length).toBe(0);
    await page.route(
      '**/api/v1/identity/challenge',
      (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html>Login</html>' }),
      { times: 1 },
    );
    await page.locator('form button.submit').click();
    await expect(page.getByRole('alert')).toContainText('Zugangsschutz');
    expect(requests.length).toBe(0);
    await page.route(setup, (route) => route.fulfill({ response: wrong }), { times: 1 });
    await page.locator('form button.submit').click();
    await expect(page.getByText(/Nicht zugelassene Herkunft.*PUBLIC_URL/)).toBeVisible();
    await page.locator('form button.submit').click();
    await page.waitForURL(origin + '/');
    expect(requests.length).toBe(3);
    for (const body of requests) {
      expect(body.includes(password) || body.includes(instance.code)).toBe(false);
      expect(Object.keys(JSON.parse(body) as object)).toEqual(['encrypted']);
    }
    expect(
      (await client.post(login, { data: JSON.parse(requests[2]!) as object, headers })).status(),
    ).toBe(400);
    expect(
      (
        await client.post(login, {
          headers: { Origin: origin.replace('localhost', '127.0.0.1') },
          data: await payload(client, 'auth/sign-in/email', data),
        })
      ).ok(),
    ).toBe(true);
  } finally {
    await instance.dispose();
  }
});
