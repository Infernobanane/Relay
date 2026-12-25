import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Req,
  Param,
  Body,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  projects,
  members,
  channels,
  user,
  channelMembers,
  invitations,
  session,
  entries,
} from '../../../../libs/db/schema.ts';
import { named, changeRole, newChannel } from '../../../../libs/contracts/relay.ts';
import { db } from '../database.ts';
import { requireUser } from '../identity/auth.ts';
import { projectRole, ensureLead, one, visibleChannels, visible } from '../access/permissions.ts';
import { disconnect } from '../chat/live.ts';
import { unused } from './invitations-controller.ts';

@Controller('api/v1')
export class ProjectsController {
  @Post('projects')
  async create(@Req() req: Request, @Body() body: unknown) {
    const person = await requireUser(req);
    if (!person.owner) throw new ForbiddenException();
    return db.transaction(async (tx) => {
      const project = one(
        await tx
          .insert(projects)
          .values(named.parse(body))
          .returning({ id: projects.id, name: projects.name }),
      );
      await tx.insert(members).values({ projectId: project.id, userId: person.id, role: 'lead' });
      await tx.insert(channels).values({ projectId: project.id, name: 'allgemein' });
      return { ...project, role: 'lead' };
    });
  }

  @Get('projects/:id')
  async read(@Req() req: Request, @Param('id') id: string) {
    const person = await requireUser(req);
    const role = await projectRole(person.id, id);
    return {
      ...one(
        await db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(eq(projects.id, id)),
      ),
      role,
    };
  }

  @Get('projects/:id/channels')
  async channels(@Req() req: Request, @Param('id') id: string) {
    const person = await requireUser(req);
    await projectRole(person.id, id);
    const list = await visibleChannels(person.id)
      .where(and(eq(channels.projectId, id), visible))
      .orderBy(channels.createdAt);
    return list.map(({ id, name, private: restricted }) => ({ id, name, private: restricted }));
  }

  @Post('projects/:id/channels')
  async addChannel(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    const person = await requireUser(req);
    ensureLead(await projectRole(person.id, id));
    const data = newChannel.parse(body);
    return db.transaction(async (tx) => {
      const channel = one(
        await tx
          .insert(channels)
          .values({ projectId: id, name: data.name, private: data.private })
          .returning(),
      );
      if (channel.private) {
        const users = new Set([...data.members, person.id]);
        const roster = await tx.select().from(members).where(eq(members.projectId, id));
        if (roster.filter((member) => users.has(member.userId)).length !== users.size)
          throw new BadRequestException();
        await tx
          .insert(channelMembers)
          .values([...users].map((userId) => ({ userId, projectId: id, channelId: channel.id })));
      }
      return { id: channel.id, name: channel.name, private: channel.private };
    });
  }

  @Get('projects/:id/team')
  async team(@Req() req: Request, @Param('id') id: string) {
    const role = await projectRole((await requireUser(req)).id, id);
    const people = await db
      .select({
        id: user.id,
        name: user.name,
        image: user.image,
        role: members.role,
        owner: user.owner,
        blocked: user.blocked,
      })
      .from(members)
      .innerJoin(user, eq(user.id, members.userId))
      .where(eq(members.projectId, id))
      .orderBy(user.name);
    const pending =
      role === 'lead'
        ? await db
            .select({
              id: invitations.id,
              email: invitations.email,
              role: invitations.role,
              expiresAt: invitations.expiresAt,
            })
            .from(invitations)
            .where(and(eq(invitations.projectId, id), unused()))
        : [];
    return { members: people, invitations: pending };
  }

  @Patch('projects/:id/members/:target')
  async change(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('target') target: string,
    @Body() body: unknown,
  ) {
    return this.modify(req, id, target, body);
  }
  @Delete('projects/:id/members/:target')
  async modify(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('target') target: string,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req);
    if (target === person.id) throw new ForbiddenException();
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${id}))`);
      ensureLead(await projectRole(person.id, id, tx));
      const condition = and(eq(members.projectId, id), eq(members.userId, target));
      const [account] = await tx.select().from(user).where(eq(user.id, target));
      if (account?.owner) throw new ForbiddenException();
      if (req.method === 'DELETE') {
        one(await tx.delete(members).where(condition).returning());
        await tx
          .update(entries)
          .set({ assigneeId: null })
          .where(and(eq(entries.projectId, id), eq(entries.assigneeId, target)));
      } else one(await tx.update(members).set(changeRole.parse(body)).where(condition).returning());
    });
    disconnect(target);
    return { ok: true };
  }

  @Patch('users/:target')
  async block(@Req() req: Request, @Param('target') target: string, @Body() body: unknown) {
    if (!(await requireUser(req)).owner) throw new ForbiddenException();
    const change = z.strictObject({ blocked: z.boolean() }).parse(body);
    await db.transaction(async (tx) => {
      one(
        await tx
          .update(user)
          .set(change)
          .where(and(eq(user.id, target), ne(user.owner, true)))
          .returning(),
      );
      if (change.blocked) await tx.delete(session).where(eq(session.userId, target));
    });
    disconnect(target);
    return { ok: true };
  }
}
