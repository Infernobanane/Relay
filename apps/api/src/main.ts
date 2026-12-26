import 'reflect-metadata';
import { access, mkdir, constants, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Server } from 'node:http';
import { ExpressAdapter } from '@nestjs/platform-express';
import { NestFactory } from '@nestjs/core';
import { Module, HttpException, type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
import express, { type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { ZodError } from 'zod';
import { sql } from 'drizzle-orm';
import { instance } from '../../../libs/db/schema.ts';
import { secureOrigin } from '../../../libs/contracts/address.mjs';
import { initializeAuthority } from './mcp/server/config.ts';
import { env, mediaRoot, address, canBind, loadAddress } from './config.ts';
import { db, initialize } from './database.ts';
import { IntegrationsController } from './providers/controller.ts';
import { AccountController } from './identity/account-controller.ts';
import { IdentityController } from './identity/identity-controller.ts';
import { ProjectsController } from './projects/projects-controller.ts';
import { InvitationsController } from './projects/invitations-controller.ts';
import { DesktopController, DeviceController } from './desktop/controller.ts';
import { ChatController } from './chat/chat-controller.ts';
import { EntriesController } from './tasks/entries-controller.ts';
import { MediaController } from './storage/media-controller.ts';
import { attachLive } from './chat/live.ts';
import { scheduleCleanup } from './storage/cleanup.ts';
import { AgentsController } from './orchestration/agents-controller.ts';
import { PreviewController } from './orchestration/preview-controller.ts';
import { PlansController } from './orchestration/plans-controller.ts';
import { RunsController } from './orchestration/runs-controller.ts';
import { pauseAfterRestart } from './orchestration/automation.ts';
import { startWorkers } from './orchestration/worker.ts';
import { BillingError } from './billing/ledger.ts';
import { attachMcp } from './mcp/server/http.ts';
import { ClientController } from './mcp/server/controller.ts';
import { McpController } from './mcp/controller.ts';
import { McpError, initializeMcp } from './mcp/access.ts';
import { GithubController } from './github/controller.ts';
import { BillingController } from './billing/controller.ts';

@Catch()
class ApiErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;
    if (error instanceof McpError) {
      res.status(error.getStatus()).json({ message: error.message });
      return;
    }
    if (error instanceof BillingError) {
      res.status(error.getStatus()).json({ message: error.message, code: error.code });
      return;
    }
    const duplicate =
      error instanceof Error &&
      error.cause instanceof Error &&
      'code' in error.cause &&
      error.cause.code === '23505';
    const status =
      error instanceof HttpException
        ? error.getStatus()
        : error instanceof ZodError
          ? 400
          : duplicate
            ? 409
            : 500;
    if (status >= 500) console.error('API error', error instanceof Error ? error.name : 'unknown');
    const messages: Record<number, string> = {
      400: 'Bitte überprüfe deine Eingaben.',
      401: 'Bitte melde dich erneut an.',
      403: 'Keine Berechtigung.',
      404: 'Nicht gefunden oder nicht freigegeben.',
      409: 'Eintrag existiert bereits oder wurde geändert.',
      502: 'Der Dienst konnte nicht bestätigt werden. Prüfe Adresse, Modellzugriff und Zugangsdaten.',
      503: 'GitHub ist derzeit nicht erreichbar. Bitte prüfe die Verbindung und versuche es erneut.',
      413: 'Datei zu groß. Maximal 64 MiB pro Datei.',
      415: 'Bitte nutze PNG, JPEG, WebP, MP4 oder WebM.',
    };
    res
      .status(status)
      .json({ message: messages[status] ?? 'Die Anfrage konnte nicht verarbeitet werden.' });
  }
}

@Module({
  controllers: [
    IdentityController,
    AccountController,
    IntegrationsController,
    ProjectsController,
    InvitationsController,
    ChatController,
    DesktopController,
    DeviceController,
    MediaController,
    EntriesController,
    AgentsController,
    PreviewController,
    RunsController,
    PlansController,
    BillingController,
    GithubController,
    McpController,
    ClientController,
  ],
})
class RelayModule {}

const web = resolve('dist/web/browser');
await initialize();
const [settings] = await db.select({ setupOrigin: instance.setupOrigin }).from(instance);
loadAddress(settings);
initializeAuthority();
console.log(
  'Relay · PORT=' +
    env.PORT +
    ' · ' +
    (canBind ? 'Öffentliche HTTPS-Adresse bei der Einrichtung bestätigen' : 'PUBLIC_URL=' + address.url),
);
await pauseAfterRestart();
await initializeMcp();
await mkdir(mediaRoot, { recursive: true });
await access(mediaRoot, constants.W_OK);
const server = express();
const app = await NestFactory.create(RelayModule, new ExpressAdapter(server), {
  bodyParser: false,
  logger: ['error', 'warn'],
});
server.disable('x-powered-by');
server.set('trust proxy', (_ip: string, hop: number) => !address.local && hop === 0);
const { prefix } = address;
const indexHtml = (await readFile(resolve(web, 'index.html'), 'utf8')).replace(
  '<base href="/"',
  '<base href="' + prefix + '/"',
);
if (prefix) {
  server.use((req: Request, res: Response, next: NextFunction) => {
    // The reverse proxy forwards the path unchanged. Health checks and OAuth
    // discovery have fixed root paths, independent of the application's mount.
    if (
      req.path === '/api/health' ||
      req.path === '/.well-known/oauth-authorization-server' + prefix ||
      req.path === '/.well-known/oauth-protected-resource' ||
      req.path === '/.well-known/oauth-protected-resource' + prefix + '/mcp'
    )
      return next();
    if (req.path === prefix && req.method === 'GET') return res.redirect(308, prefix + '/');
    if (!req.path.startsWith(prefix + '/')) return res.sendStatus(404);
    req.url = req.url.slice(prefix.length);
    return next();
  });
}
server.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        'default-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'connect-src': [
          "'self'",
          () => address.origins.map((origin) => origin.replace(/^http/, 'ws')).join(' '),
        ],
        'upgrade-insecure-requests': null,
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
  }),
);
attachMcp(server);
server.use('/api', (req: Request, res: Response, next: NextFunction) => {
  res.set('Cache-Control', 'private, no-store');
  const origin = req.headers.origin;
  const setupCandidate =
    canBind &&
    req.method === 'POST' &&
    req.path === '/v1/setup' &&
    secureOrigin(origin) &&
    req.headers['sec-fetch-site'] === 'same-origin';
  if (
    !['GET', 'HEAD'].includes(req.method) &&
    !address.origins.includes(origin ?? '') &&
    !setupCandidate
  ) {
    res.status(403).json({
      code: 'ORIGIN_MISMATCH',
      message:
        !origin || origin === 'null'
          ? 'Nicht zugelassene Herkunft. Der Origin-Header fehlt oder ist ungültig. Prüfe, ob der Proxy ihn unverändert weiterleitet.'
          : 'Nicht zugelassene Herkunft. Für Relay gilt ' +
            address.url +
            '. Prüfe PUBLIC_URL und die Weiterleitung des Origin-Headers. Erstelle den Container nach Änderungen neu.',
    });
    return;
  }
  next();
});
server.use(
  ['/api/auth/sign-in', '/api/v1/setup', '/api/v1/invitations', '/api/v1/account'],
  rateLimit({
    windowMs: 60000,
    limit: 40,
    message: { message: 'Zu viele Versuche. Bitte warte eine Minute.' },
  }),
);
server.use('/api/v1/desktop/pair', rateLimit({ windowMs: 60000, limit: 30 }));
server.use('/api/v1/integrations', rateLimit({ windowMs: 60000, limit: 40 }));
server.use('/api/v1/identity/challenge', rateLimit({ windowMs: 60000, limit: 100 }));
server.use('/api', express.json({ limit: '80kb' }));
server.get('/api/health', async (_req, res) => {
  await db.execute(sql`SELECT 1`);
  await access(mediaRoot, constants.W_OK);
  res.json({ ok: true });
});
const sendApp = (_req: Request, res: Response) =>
  res.set('Cache-Control', 'no-store').type('html').send(indexHtml);
server.get('/index.html', sendApp);
server.use(express.static(web, { index: false, redirect: false }));
server.get(/^(?!\/api(?:\/|$))[^.]*$/, sendApp);
app.useGlobalFilters(new ApiErrors());
const http: Server = app.getHttpServer();
attachLive(http);
scheduleCleanup();
await app.listen(env.PORT, '0.0.0.0');
startWorkers(env.RUN_WORKERS);
