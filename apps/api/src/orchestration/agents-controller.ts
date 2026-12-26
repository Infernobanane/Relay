import { catalog } from '../../../../libs/contracts/providers.ts';
import { activePrice } from '../billing/ledger.ts';
import { grant } from '../providers/connection.ts';
import { Body, ForbiddenException, Controller, Get, Param, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { agentChange, agentDraft, testConnection } from '../../../../libs/contracts/agents.ts';
import {
  agentProfiles,
  agentVersions,
  agentLeads,
  projectConnections,
  providerConnections,
} from '../../../../libs/db/schema.ts';
import { checkId, conflict, ensureLead, ensureWriter, one, projectRole } from '../access/permissions.ts';
import { notifyAgents } from '../chat/live.ts';
import { db } from '../database.ts';
import { requireUser } from '../identity/auth.ts';
import { profiles } from './profiles.ts';

@Controller('api/v1/projects/:projectId/agents')
export class AgentsController {
  @Get()
  async list(@Req() req: Request, @Param('projectId') projectId: string) {
    const person = await requireUser(req);
    return db.transaction(async (tx) => {
      const role = await projectRole(person.id, projectId, tx);
      ensureWriter(role);
      return profiles(tx, projectId, role === 'lead');
    });
  }

  @Post()
  create(@Req() req: Request, @Param('projectId') projectId: string, @Body() body: unknown) {
    return this.save(req, projectId, body);
  }

  @Patch(':id')
  update(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.save(req, projectId, body, checkId(id));
  }

  private async save(req: Request, projectId: string, body: unknown, id?: string) {
    const person = await requireUser(req);
    const saved = await db.transaction(async (tx) => {
      // Serialize changes to the single lead assignment with project role changes.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${checkId(projectId)}))`);
      ensureLead(await projectRole(person.id, projectId, tx));
      const data = id
        ? agentChange.parse(body)
        : { ...agentDraft.parse(body), active: true, version: 0 };
      const { name, instructions, active } = data;

      const list = await profiles(tx, projectId, true);
      const current = id ? one(list.filter((p) => p.id === id)) : undefined;
      if (current && data.version !== current.version) conflict();
      const connection = data.provider ?? current?.connection.key ?? testConnection.key;
      if (data.openaiModel && connection !== 'openai') throw new ForbiddenException();
      const model =
        data.openaiModel ??
        (current?.connection.key === connection ? current.connection.model : catalog[connection].model);
      if (
        connection === 'openai' &&
        model !== catalog.openai.model &&
        model !== current?.connection.model &&
        !(await activePrice(tx, 'live', connection, model))
      )
        conflict();
      if (connection !== 'simulation') {
        if (active && !(await grant(tx, projectId, connection))) throw new ForbiddenException();
        if (!active && current?.connection.key !== connection) throw new ForbiddenException();
      } else {
        await tx.insert(providerConnections).values({ key: connection }).onConflictDoNothing();
        await tx.insert(projectConnections).values({ projectId, connection }).onConflictDoNothing();
      }
      const otherActive = list.some((p) => p.active && p.id !== id);
      if (current?.lead && !active && otherActive) conflict();

      const version = data.version + 1;
      const profile = current
        ? one(
            await tx
              .update(agentProfiles)
              .set({ version, name })
              .where(and(eq(agentProfiles.projectId, projectId), eq(agentProfiles.id, current.id)))
              .returning(),
          )
        : one(await tx.insert(agentProfiles).values({ projectId, name }).returning());
      const profileId = profile.id;
      await tx.insert(agentVersions).values({
        projectId,
        profileId,
        version,
        connection,
        model,
        name,
        instructions,
        active,
      });
      if (active && (data.lead || !otherActive)) {
        await tx
          .insert(agentLeads)
          .values({ projectId, profileId })
          .onConflictDoUpdate({ target: agentLeads.projectId, set: { profileId } });
      } else if (current?.lead && !active) {
        await tx.delete(agentLeads).where(eq(agentLeads.projectId, projectId));
      }
      return one((await profiles(tx, projectId, true)).filter((p) => p.id === profileId));
    });
    notifyAgents(projectId);
    return saved;
  }
}
