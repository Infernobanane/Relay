import { Body, Controller, Get, Param, Post, Query, Req, BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import { and, eq, inArray, gt, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  messages,
  chatLinks,
  jobs,
  runs,
  runSteps,
  agentVersions,
  attachments,
  user,
  entries,
  revisions,
} from '../../../../libs/db/schema.ts';
import { draft } from '../../../../libs/contracts/relay.ts';
import { db } from '../database.ts';
import { channelAccess, ensureWriter, ensureLead, one, conflict } from '../access/permissions.ts';
import { requireUser } from '../identity/auth.ts';
import { publicState, queue } from '../desktop/channel.ts';
import { activeChats } from '../mcp/server/chat.ts';
import { notify } from './live.ts';
import { blockWaiting, stepName } from '../orchestration/planning.ts';
import { appendMessage, lockChannel } from './append-message.ts';

const originalTask = alias(revisions, 'original_task');

@Controller('api/v1/channels/:channelId/messages')
export class ChatController {
  @Get()
  async history(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Query('after') cursor: unknown,
  ) {
    const after = z.coerce.number().int().min(0).max(2147483647).default(0).parse(cursor);
    const viewer = await requireUser(req);
    await channelAccess(viewer.id, channelId);
    const page = await db
      .select({
        id: messages.id,
        position: messages.position,
        body: messages.body,
        createdAt: messages.createdAt,
        origin: messages.origin,
        authorId: messages.userId,
        desktopModel: messages.desktopModel,
        author: sql<string>`coalesce(${user.name}, ${agentVersions.name},${chatLinks.name},'ChatGPT')`,
        agent: {
          jobId: jobs.id,
          profileId: runSteps.profileId,
          version: runSteps.version,
          model: agentVersions.model,
          entryId: runs.entryId,
          revision: runs.revision,
          taskMessageId: originalTask.messageId,
          sourceIds: sql<string[]>`${runSteps.sourceIds} || ${runSteps.handoffIds}`,
          stepName,
          hasTool: sql<boolean>`${runSteps.mcpCallId} is not null`,
          githubCount: sql<number | null>`jsonb_array_length(${runSteps.github}->'files')`,
          inputCharacters: jobs.inputCharacters,
        },
        kind: entries.kind,
        entryId: revisions.entryId,
        revision: revisions.revision,
      })
      .from(messages)
      .leftJoin(user, eq(user.id, messages.userId))
      .leftJoin(chatLinks, eq(chatLinks.id, messages.chatLinkId))
      .leftJoin(jobs, eq(jobs.id, messages.jobId))
      .leftJoin(runs, eq(runs.id, jobs.runId))
      .leftJoin(runSteps, eq(runSteps.id, jobs.stepId))
      .leftJoin(
        agentVersions,
        and(
          eq(agentVersions.profileId, runSteps.profileId),
          eq(agentVersions.version, runSteps.version),
        ),
      )
      .leftJoin(
        originalTask,
        and(eq(originalTask.entryId, runs.entryId), eq(originalTask.revision, runs.revision)),
      )
      .leftJoin(revisions, eq(revisions.messageId, messages.id))
      .leftJoin(entries, eq(entries.id, revisions.entryId))
      .where(and(eq(messages.channelId, channelId), gt(messages.position, after)))
      .orderBy(messages.position)
      .limit(101);
    const rows = page.slice(0, 100);
    const files = rows.length
      ? await db
          .select({
            id: attachments.id,
            messageId: attachments.messageId,
            name: attachments.name,
            mime: attachments.mime,
            size: attachments.size,
          })
          .from(attachments)
          .where(
            inArray(
              attachments.messageId,
              rows.map((row) => row.id),
            ),
          )
      : [];
    const work = await db
      .select({
        id: entries.id,
        kind: entries.kind,
        revision: entries.revision,
        done: entries.done,
        assigneeId: entries.assigneeId,
        approvedBy: user.name,
      })
      .from(entries)
      .leftJoin(user, eq(user.id, entries.approvedBy))
      .where(eq(entries.channelId, channelId))
      .orderBy(entries.createdAt);
    return {
      desktop: await publicState(channelId, viewer.id),
      chatPeers: (await activeChats(db, channelId)).map(({ name, expiresAt }) => ({ name, expiresAt })),
      messages: rows.map((row) => ({
        ...row,
        agent:
          row.origin === 'agent'
            ? {
                ...row.agent,
                hasTool: row.agent?.hasTool || undefined,
                githubCount: row.agent?.githubCount ?? undefined,
                stepName: row.agent?.stepName ?? undefined,
              }
            : null,
        files: files
          .filter((file) => file.messageId === row.id)
          .map(({ id, name, mime, size }) => ({ id, name, mime, size })),
      })),
      more: page.length > 100,
      entries: work,
    };
  }

  @Post()
  async post(@Req() req: Request, @Param('channelId') channelId: string, @Body() body: unknown) {
    const data = draft.parse(body);
    const person = await requireUser(req);
    const userId = person.id;
    ensureWriter((await channelAccess(userId, channelId)).role);
    const result = await db.transaction(async (tx) => {
      const channel = await lockChannel(tx, channelId);
      const { projectId } = channel;
      ensureWriter((await channelAccess(userId, channelId, tx)).role);
      const [prior] = await tx
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.channelId, channelId),
            eq(messages.userId, userId),
            eq(messages.clientMessageId, data.clientMessageId),
          ),
        );
      if (prior) return prior;
      const message = await appendMessage(
        tx,
        channel,
        { origin: 'human', userId, clientMessageId: data.clientMessageId },
        data.body,
      );
      if (data.desktopId) await queue(tx, person, channel.id, data.desktopId, message.position);
      if (data.files.length) {
        const files = await tx
          .update(attachments)
          .set({ messageId: message.id })
          .where(
            and(
              inArray(attachments.id, data.files),
              eq(attachments.channelId, channelId),
              eq(attachments.userId, userId),
              isNull(attachments.messageId),
            ),
          )
          .returning();
        if (files.length !== data.files.length) throw new BadRequestException('Ungültiger Anhang.');
      }
      if (data.kind) {
        if (data.kind === 'knowledge' && data.entryId) {
          const previous = one(
            await tx
              .select()
              .from(entries)
              .where(and(eq(entries.channelId, channelId), eq(entries.id, data.entryId))),
          );
          if (previous.done) ensureLead((await channelAccess(userId, channelId, tx)).role);
        }
        const [entry] =
          data.entryId && data.revision
            ? await tx
                .update(entries)
                .set({ revision: sql`${entries.revision}+1`, done: false, approvedBy: null })
                .where(
                  and(
                    eq(entries.id, data.entryId),
                    eq(entries.channelId, channelId),
                    eq(entries.kind, data.kind),
                    eq(entries.revision, data.revision),
                  ),
                )
                .returning()
            : await tx
                .insert(entries)
                .values({ projectId, channelId, userId, kind: data.kind })
                .returning();
        if (!entry) conflict();
        if (data.kind === 'task' && data.entryId && data.revision)
          await blockWaiting(tx, data.entryId, data.revision);
        await tx
          .insert(revisions)
          .values({ entryId: entry.id, messageId: message.id, revision: entry.revision, channelId });
      }
      return message;
    });
    notify(channelId);
    return { id: result.id };
  }
}
