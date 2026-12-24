import { Body, Controller, Post, Req, Param, Delete, ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { randomBytes } from 'node:crypto';
import { eq, and, isNull, gt, sql } from 'drizzle-orm';
import { accept, invite, ticket } from '../../../../libs/contracts/relay.ts';
import { invitations as links, projects, user, members } from '../../../../libs/db/schema.ts';
import { db } from '../database.ts';
import { address } from '../config.ts';
import { openCredentials } from '../identity/credentials.ts';
import { digest, current, createAccount, requireUser } from '../identity/auth.ts';
import { ensureLead, one, projectRole, checkId, conflict } from '../access/permissions.ts';

export const unused = () =>
  and(isNull(links.acceptedAt), isNull(links.revokedAt), gt(links.expiresAt, new Date()));
const valid = (token: string) => and(eq(links.hash, digest(token)), unused());
@Controller('api/v1')
export class InvitationsController {
  @Post('projects/:id/invitations')
  async invite(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    const person = await requireUser(req);
    ensureLead(await projectRole(person.id, id));
    const data = invite.parse(body);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 86400000);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${data.email}))`);
      const [existing] = await tx
        .select()
        .from(user)
        .innerJoin(members, eq(user.id, members.userId))
        .where(and(eq(user.email, data.email), eq(members.projectId, id)));
      if (existing) conflict();
      await tx
        .update(links)
        .set({ revokedAt: new Date() })
        .where(and(eq(links.projectId, id), eq(links.email, data.email), unused()));
      await tx.insert(links).values({ ...data, projectId: id, hash: digest(token), expiresAt });
    });
    return { url: address.url + '/invite#' + token };
  }

  @Delete('projects/:id/invitations/:link')
  async revoke(@Req() req: Request, @Param('id') id: string, @Param('link') link: string) {
    ensureLead(await projectRole((await requireUser(req)).id, id));
    one(
      await db
        .update(links)
        .set({ revokedAt: new Date() })
        .where(and(eq(links.projectId, id), eq(links.id, checkId(link)), unused()))
        .returning(),
    );
    return { ok: true };
  }

  @Post('invitations/preview')
  async preview(@Body() body: unknown) {
    const { token } = ticket.parse(await openCredentials(body, 'invitations/preview'));
    const link = one(
      await db
        .select({
          email: links.email,
          role: links.role,
          expiresAt: links.expiresAt,
          project: projects.name,
        })
        .from(links)
        .innerJoin(projects, eq(links.projectId, projects.id))
        .where(valid(token)),
    );
    const [person] = await db.select({ id: user.id }).from(user).where(eq(user.email, link.email));
    return { ...link, existing: !!person };
  }

  @Post('invitations/accept')
  async accept(@Req() req: Request, @Body() body: unknown) {
    const data = accept.parse(await openCredentials(body, 'invitations/accept'));
    const person = await current(req);
    const projectId = await db.transaction(async (tx) => {
      const link = one(await tx.select().from(links).where(valid(data.token)));
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${link.email}))`);
      one(await tx.update(links).set({ acceptedAt: new Date() }).where(valid(data.token)).returning());
      const [existing] = await tx.select().from(user).where(eq(user.email, link.email));
      let userId: string;
      if (existing) {
        if (existing.blocked || person?.id !== existing.id || data.password !== undefined)
          throw new ForbiddenException('Bitte mit dem eingeladenen Konto anmelden.');
        userId = existing.id;
      } else {
        if (!data.name || !data.password || person)
          throw new ForbiddenException('Bitte ein eigenes Konto einrichten.');
        userId = await createAccount(tx, link.email, data.name, data.password);
      }
      await tx.insert(members).values({ projectId: link.projectId, userId, role: link.role });
      return link.projectId;
    });
    return { ok: true, projectId };
  }
}
