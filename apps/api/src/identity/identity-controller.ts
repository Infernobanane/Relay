import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  Res,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { issueChallenge, openCredentials } from './credentials.ts';
import { fromNodeHeaders } from 'better-auth/node';
import { z } from 'zod';
import { and, eq, gt, sql } from 'drizzle-orm';
import { setup } from '../../../../libs/contracts/relay.ts';
import { instance, members, projects, session } from '../../../../libs/db/schema.ts';
import { db } from '../database.ts';
import { initializeAuthority } from '../mcp/server/config.ts';
import { env, address, canBind, loadAddress } from '../config.ts';
import { secureOrigin } from '../../../../libs/contracts/address.mjs';
import { auth, createAccount, current, digest, requireUser } from './auth.ts';
import { conflict } from '../access/permissions.ts';
import { disconnect } from '../chat/live.ts';

const credentials = z.object({ email: z.email().toLowerCase(), password: z.string().max(128) });
@Controller('api')
export class IdentityController {
  @Get('v1/state')
  async state(@Req() req: Request) {
    const [settings] = await db.select().from(instance);
    const routing = { url: address.url, origins: address.origins, canBind };
    const person = settings ? await current(req) : null;
    if (!settings || !person) return { ready: !!settings, user: null, projects: [], routing };
    const list = await db
      .select({ id: projects.id, name: projects.name, role: members.role })
      .from(projects)
      .innerJoin(members, eq(projects.id, members.projectId))
      .where(eq(members.userId, person.id))
      .orderBy(projects.createdAt);
    const { id, email, name, owner, image } = person;
    return {
      ready: true,
      routing,
      user: { id, email, name, owner, image },
      instance: settings.name,
      projects: list,
    };
  }

  @Get('v1/identity/challenge')
  challenge() {
    return issueChallenge();
  }

  @Post('v1/setup')
  async setup(@Req() req: Request, @Body() body: unknown) {
    const input = setup.parse(await openCredentials(body, 'setup'));
    const origin = req.headers.origin;
    // A rewritten Origin must never silently turn a public installation into a local one.
    const setupOrigin = input.bindOrigin ?? null;
    if (setupOrigin !== null) {
      if (
        !canBind ||
        !secureOrigin(origin) ||
        setupOrigin !== origin ||
        req.headers['sec-fetch-site'] !== 'same-origin'
      )
        throw new ForbiddenException();
    } else if (!address.origins.includes(origin ?? '')) throw new ForbiddenException();
    if (digest(input.token) !== env.SETUP_HASH)
      throw new ForbiddenException('Einrichtungscode ungültig.');
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(431601)`);
      if ((await tx.select().from(instance)).length) conflict();
      await tx.insert(instance).values({ name: input.instance, setupOrigin });
      await createAccount(tx, input.email, input.name, input.password, true);
    });
    loadAddress({ setupOrigin });
    initializeAuthority();
    return { ok: true };
  }

  @Post('auth/sign-in/email')
  async login(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const result = await auth().api.signInEmail({
      body: credentials.parse(await openCredentials(body, 'auth/sign-in/email')),
      headers: fromNodeHeaders(req.headers),
      asResponse: true,
    });
    if (!result.ok)
      throw new UnauthorizedException('Anmeldung fehlgeschlagen. Prüfe E-Mail und Passwort.');
    res.setHeader('Set-Cookie', result.headers.getSetCookie());
    return { ok: true };
  }

  @Post('auth/sign-out')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const person = await current(req);
    const result = await auth().api.signOut({ headers: fromNodeHeaders(req.headers), asResponse: true });
    res.setHeader('Set-Cookie', result.headers.getSetCookie());
    if (person) disconnect(person.id, person.sessionId);
    return { ok: true };
  }

  @Get('v1/sessions')
  async sessions(@Req() req: Request) {
    const person = await requireUser(req);
    const list = await db
      .select({ id: session.id, device: session.userAgent, createdAt: session.createdAt })
      .from(session)
      .where(and(eq(session.userId, person.id), gt(session.expiresAt, new Date())));
    return list.map((item) => ({ ...item, current: item.id === person.sessionId }));
  }

  @Delete('v1/sessions/:id')
  async revoke(@Req() req: Request, @Param('id') id: string) {
    const person = await requireUser(req);
    await db.delete(session).where(and(eq(session.userId, person.id), eq(session.id, id)));
    disconnect(person.id, id);
    return { ok: true };
  }
}
