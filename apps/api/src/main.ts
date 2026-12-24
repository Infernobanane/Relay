import 'reflect-metadata';
import { access, mkdir, constants } from 'node:fs/promises';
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
import { env, mediaRoot, trustedOrigins } from './config.ts';
import { db, initialize } from './database.ts';
import { IdentityController } from './identity/identity-controller.ts';
import { ProjectsController } from './projects/projects-controller.ts';
import { InvitationsController } from './projects/invitations-controller.ts';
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
    ProjectsController,
    InvitationsController,
    ChatController,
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
if (env.PUBLIC_URL.startsWith('https:')) server.set('trust proxy', 1);
server.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        'default-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'connect-src': ["'self'", ...trustedOrigins.map((origin) => origin.replace(/^http/, 'ws'))],
        'upgrade-insecure-requests': null,
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
  }),
);
attachMcp(server);
server.use('/api', (req: Request, res: Response, next: NextFunction) => {
  res.set('Cache-Control', 'private, no-store');
  if (!['GET', 'HEAD'].includes(req.method) && !trustedOrigins.includes(req.headers.origin ?? '')) {
    res.status(403).json({
      code: 'ORIGIN_MISMATCH',
      message:
        'Nicht zugelassene Herkunft. Öffne ' +
        env.PUBLIC_URL +
        ' oder prüfe PUBLIC_URL und PORT in der .env sowie die Origin-Weiterleitung des Proxys.',
    });
    return;
  }
  next();
});
server.use(
  ['/api/auth/sign-in', '/api/v1/setup', '/api/v1/invitations'],
  rateLimit({
    windowMs: 60000,
    limit: 40,
    message: { message: 'Zu viele Versuche. Bitte warte eine Minute.' },
  }),
);
server.use('/api/v1/identity/challenge', rateLimit({ windowMs: 60000, limit: 100 }));
server.use('/api', express.json({ limit: '80kb' }));
server.get('/api/health', async (_req, res) => {
  await db.execute(sql`SELECT 1`);
  await access(mediaRoot, constants.W_OK);
  res.json({ ok: true });
});
server.use(express.static(web, { index: false, redirect: false }));
server.get(/^(?!\/api(?:\/|$))[^.]*$/, (_req, res) => res.sendFile(resolve(web, 'index.html')));
app.useGlobalFilters(new ApiErrors());
const http: Server = app.getHttpServer();
attachLive(http);
scheduleCleanup();
await app.listen(env.PORT, '0.0.0.0');
startWorkers(env.RUN_WORKERS);
