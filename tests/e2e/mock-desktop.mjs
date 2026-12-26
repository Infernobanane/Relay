// Isolated child process. The only real HTTP traffic is the local Relay fixture.
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { createHash } from 'node:crypto';
const { privateKey, publicKey } = await generateKeyPair('RS256');
const http = globalThis.fetch;
const issuer = 'https://auth.openai.com';
globalThis.fetch = async (target, init) => {
  const url = String(target);
  if (url.startsWith('http://localhost:4399/api/v1/desktop/')) return http(target, init);
  if (url === issuer + '/.well-known/jwks.json')
    return Response.json({ keys: [{ ...(await exportJWK(publicKey)), kid: 'fixture', alg: 'RS256' }] });
  if (url === issuer + '/api/accounts/oauth/token') {
    const form = init.body;
    const [nonce, challenge] = form.get('code').split('.');
    if (
      form.get('client_id') !== 'oaiapp_fixture' ||
      createHash('sha256').update(form.get('code_verifier')).digest('base64url') !== challenge
    )
      return new Response(null, { status: 400 });
    const jwt = await new SignJWT({ nonce, email: 'owner@example.org' })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
      .setIssuer(issuer)
      .setAudience('oaiapp_fixture')
      .setSubject('local-test')
      .setExpirationTime('5m')
      .sign(privateKey);
    return Response.json({
      id_token: jwt,
      access_token: 'fixtureOnly',
      refresh_token: 'fixtureRefresh',
      token_type: 'Bearer',
      scope: 'openid chatgpt.tokens.use.direct',
      expires_in: 3600,
    });
  }
  if (
    !url.startsWith('https://api.openai.com/v1/') ||
    new Headers(init.headers).get('authorization') !== 'Bearer fixtureOnly'
  )
    throw new Error('Unexpected request');
  if (url.endsWith('/models'))
    return Response.json({
      models: [
        { slug: 'test-small', display_name: 'Klein', visibility: 'list' },
        { slug: 'test-large', display_name: 'Groß', visibility: 'list' },
        { slug: 'hidden', display_name: 'Versteckt', visibility: 'hide' },
      ],
    });
  if (!url.endsWith('/responses')) throw new Error('Endpoint');
  const data = JSON.parse(init.body);
  if (
    data.store !== false ||
    data.stream !== true ||
    data.model !== 'test-large' ||
    data.tools.length !== 1 ||
    data.tools[0].tools.length !== 1 ||
    data.tools[0].tools[0].name !== 't0_Atelier_inspect' ||
    JSON.stringify(data).includes('Nicht freigegeben')
  )
    throw new Error('Context');
  const last = data.input.at(-1);
  let output = [],
    text = '';
  if (last.type === 'function_call_output') {
    if (last.output.includes('User denied')) text = 'Vorgang abgelehnt.';
    else if (last.output.includes('Würfel')) text = 'Die Szene enthält einen Würfel.';
    else throw new Error('Invalid result');
  } else if (last.content === 'Was war in der Szene?') {
    text = data.input.some((item) => item.role === 'assistant' && item.content.includes('Würfel'))
      ? 'Ich erinnere mich an den Würfel.'
      : 'Neuer Kontext.';
  } else {
    text = 'Ich prüfe die Szene.';
    output = [
      {
        type: 'function_call',
        name: 't0_Atelier_inspect',
        namespace: 'relay',
        arguments: '{"scene":"Werkstatt"}',
        call_id: 'call_demo',
      },
    ];
  }
  const events = [
    { type: 'response.output_text.delta', delta: text },
    { type: 'response.completed', response: { status: 'completed', output } },
  ];
  return new Response(
    events.map((e) => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
};
