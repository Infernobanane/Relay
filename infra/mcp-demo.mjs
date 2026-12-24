import { publicAddress } from '../libs/contracts/address.mjs';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// Local smoke test. Only the ephemeral public key is printed. The matching
// issuer is disallowed on public Relay installations.
const issuer = 'https://demo.invalid/' + randomUUID();
const address = publicAddress(process.env.PUBLIC_URL || '', Number(process.env.PORT || 4316));
if (!address.local) throw new Error('Die MCP-Demo benötigt eine lokale HTTP-Adresse.');
const endpoint = new URL(address.url + '/mcp');
const { publicKey, privateKey } = await generateKeyPair('ES256');
const kid = 'local';
const keys = Buffer.from(JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid }] })).toString(
  'base64',
);
const command = 'docker compose -f compose.yaml -f infra/local.yaml up -d --build --wait relay-app';
console.log('1. Starte die lokale Testinstanz in einem zweiten Terminal mit diesem Befehl.\n');
console.log('RELAY_MCP_ISSUER=' + issuer + ' RELAY_MCP_JWKS_BASE64=' + keys + ' ' + command);
console.log('\n2. Öffne in Relay die Einstellungen für MCP-Clients. Wähle ein Simulationsprofil.');
console.log('   Client-ID  relay-demo\n   Subjekt    local');
console.log('   Erlaube Aufträge und eigene Ergebnisse. Bestätige die Freigabe.');
const io = createInterface({ input: process.stdin, output: process.stdout });
const client = new Client({ name: 'relay-demo', version: '1' });
try {
  await io.question('\n3. Drücke danach hier die Eingabetaste. ');
  const token = await new SignJWT({
    client_id: 'relay-demo',
    scope: 'agents:read agents:invoke results:read',
  })
    .setIssuer(issuer)
    .setSubject('local')
    .setAudience(endpoint.href)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime('5m')
    .setProtectedHeader({ alg: 'ES256', kid, typ: 'at+jwt' })
    .sign(privateKey);
  await client.connect(
    new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' },
    }),
  );
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError || !result.structuredContent)
      throw new Error('Das Werkzeug ist gesperrt oder nicht verfügbar.');
    return result.structuredContent;
  }
  const list = await call('list_agents', {});
  const allowed = list.agents.filter(
    (a) => a.canInvoke && !a.requiresApproval && a.model === 'relay-test-v1',
  );
  if (allowed.length !== 1) throw new Error('Gib genau ein Simulationsprofil für die Demo frei.');
  const requestId = randomUUID();
  const receipt = await call('ask_agent', {
    agentId: allowed[0].agentId,
    requestId,
    text: 'Nenne einen Test für ein volles Inventar.',
  });
  if (!receipt.accepted) throw new Error('Relay hat den Auftrag abgelehnt.');
  console.log('Anfrage angenommen. Ich warte auf die lokale Simulation.');
  for (let count = 0; count < 30; count++) {
    await wait(1000);
    const result = await call('get_result', { requestId });
    if (result.state === 'succeeded') {
      console.log(JSON.stringify(result.text));
      break;
    }
    if (!['queued', 'claimed', 'dispatching'].includes(result.state) || count === 29)
      throw new Error('Keine Antwort. Prüfe Warteschlange und Freigabe.');
  }
} catch {
  console.error(
    'Die Demo konnte nicht abgeschlossen werden. Prüfe den lokalen Server, die Freigabe für genau ein Simulationsprofil und die Warteschlange.',
  );
  process.exitCode = 1;
} finally {
  io.close();
  await client.close();
  console.log(
    '\nWiderrufe die Demo-Freigabe. Stelle danach die ursprüngliche lokale Konfiguration wieder her.\n' +
      command,
  );
}
