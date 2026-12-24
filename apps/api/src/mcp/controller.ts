import {
  Body,
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Req,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  callRequest,
  createGrant,
  mcpStatus,
  toolName,
  schemaVersion,
} from '../../../../libs/contracts/mcp.ts';
import {
  mcpServers,
  toolGrants as grants,
  toolCalls as calls,
  jobs,
  messages,
  runSteps,
  agentVersions,
} from '../../../../libs/db/schema.ts';
import { requireUser } from '../identity/auth.ts';
import {
  channelAccess,
  checkId,
  ensureWriter,
  ensureLead,
  one,
  conflict,
} from '../access/permissions.ts';
import { db, type Transaction } from '../database.ts';
import { lockChannel } from '../chat/append-message.ts';
import { profiles } from '../orchestration/profiles.ts';
import { service, serviceInfo, checkedCall, sourceRef, revoke, McpError } from './access.ts';
import { exchange, SchemaChanged, TimedOut } from './client.ts';
import { dailyUsage, invoke } from './calls.ts';

@Controller('api/v1/channels/:channelId/mcp')
export class McpController {
  @Get()
  async status(@Req() req: Request, @Param('channelId') channelId: string) {
    const person = await requireUser(req);
    return db.transaction(async (tx) => {
      const { projectId, role } = await channelAccess(person.id, channelId, tx);
      ensureWriter(role);
      const server = serviceInfo();
      const used = await dailyUsage(tx, channelId);
      const agents = await profiles(tx, projectId);
      const records = await tx
        .select({ grant: grants, fingerprint: mcpServers.fingerprint, name: agentVersions.name })
        .from(grants)
        .innerJoin(mcpServers, eq(mcpServers.id, grants.serverId))
        .innerJoin(
          agentVersions,
          and(eq(agentVersions.profileId, grants.profileId), eq(agentVersions.version, grants.version)),
        )
        .where(and(eq(grants.channelId, channelId), isNull(grants.revokedAt)))
        .orderBy(grants.createdAt);
      const list = records
        .map(({ grant: g, name, fingerprint }) => {
          const profile = agents.find((a) => a.id === g.profileId && a.version === g.version);
          const active =
            !!profile &&
            fingerprint === server?.key &&
            g.schemaVersion === schemaVersion &&
            g.tool === toolName &&
            (g.external || profile.connection.key === 'simulation');
          return {
            id: g.id,
            name,
            profileId: g.profileId,
            version: g.version,
            dailyLimit: g.dailyLimit,
            external: g.external,
            timeoutMs: g.timeoutMs,
            used: used.find((u) => u.profileId === g.profileId)?.count ?? 0,
            active,
          };
        })
        .filter((g) => role === 'lead' || g.active);
      const recent =
        role === 'lead'
          ? await tx
              .select({
                id: calls.id,
                state: calls.state,
                name: agentVersions.name,
                durationMs: calls.durationMs,
                createdAt: calls.createdAt,
                revision: calls.sourceRevision,
              })
              .from(calls)
              .innerJoin(grants, eq(grants.id, calls.grantId))
              .innerJoin(
                agentVersions,
                and(
                  eq(agentVersions.profileId, grants.profileId),
                  eq(agentVersions.version, grants.version),
                ),
              )
              .where(eq(calls.channelId, channelId))
              .orderBy(desc(calls.createdAt))
              .limit(15)
          : [];
      return mcpStatus.parse({
        server: role === 'lead' || list.length ? server : null,
        grants: list,
        calls: recent.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      });
    });
  }
  @Post('grants')
  async grant(@Req() req: Request, @Param('channelId') channelId: string, @Body() body: unknown) {
    const person = await requireUser(req);
    if (!person.owner) throw new ForbiddenException();
    const data = createGrant.parse(body);
    const target = service();
    if (data.serverKey !== target.key) conflict();
    const authorize = async (tx: Transaction) => {
      const { role, projectId } = await channelAccess(person.id, channelId, tx);
      ensureLead(role);
      const profile = one(
        (await profiles(tx, projectId)).filter(
          (a) => a.id === data.profileId && a.version === data.version,
        ),
      );
      if (!data.external && profile.connection.key !== 'simulation') throw new ForbiddenException();
      return projectId;
    };
    await db.transaction(authorize);
    try {
      await exchange(target.target, data.timeoutMs);
    } catch (error) {
      throw new McpError(
        error instanceof SchemaChanged ? 'changed' : error instanceof TimedOut ? 'timeout' : 'failed',
      );
    }
    await db.transaction(async (tx) => {
      await lockChannel(tx, channelId);
      const projectId = await authorize(tx);
      await tx
        .insert(mcpServers)
        .values({ fingerprint: target.key, name: target.name })
        .onConflictDoNothing();
      const server = one(
        await tx
          .select({ id: mcpServers.id })
          .from(mcpServers)
          .where(eq(mcpServers.fingerprint, target.key)),
      );
      await tx.insert(grants).values({
        userId: person.id,
        channelId,
        projectId,
        serverId: server.id,
        profileId: data.profileId,
        version: data.version,
        tool: toolName,
        schemaVersion,
        external: data.external,
        dailyLimit: data.dailyLimit,
        timeoutMs: data.timeoutMs,
      });
    });
    return { ok: true };
  }
  @Patch('grants/:id')
  async revoke(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const person = await requireUser(req);
    z.strictObject({ revoke: z.literal(true) }).parse(body);
    await db.transaction(async (tx) => {
      await lockChannel(tx, checkId(channelId));
      ensureLead((await channelAccess(person.id, channelId, tx)).role);
      one(
        await tx
          .select()
          .from(grants)
          .where(
            and(eq(grants.id, checkId(id)), eq(grants.channelId, channelId), isNull(grants.revokedAt)),
          ),
      );
      await revoke(tx, id);
    });
    return { ok: true };
  }
  @Post('calls')
  async call(@Req() req: Request, @Param('channelId') channelId: string, @Body() body: unknown) {
    return invoke(await requireUser(req), channelId, callRequest.parse(body));
  }
  @Get('references/:jobId')
  async reference(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('jobId') jobId: string,
  ) {
    const person = await requireUser(req);
    return db.transaction(async (tx) => {
      ensureWriter((await channelAccess(person.id, channelId, tx)).role);
      const { id } = one(
        await tx
          .select({ id: runSteps.mcpCallId })
          .from(jobs)
          .innerJoin(runSteps, eq(runSteps.id, jobs.stepId))
          .innerJoin(messages, eq(messages.jobId, jobs.id))
          .where(
            and(
              eq(jobs.id, checkId(jobId)),
              eq(jobs.channelId, channelId),
              eq(messages.channelId, channelId),
              eq(jobs.state, 'succeeded'),
            ),
          ),
      );
      if (!id) throw new NotFoundException();
      return sourceRef((await checkedCall(tx, channelId, id)).call);
    });
  }
}
