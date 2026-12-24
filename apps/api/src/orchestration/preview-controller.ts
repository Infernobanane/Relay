import { loadFiles, previewFiles, rememberCheck } from '../github/access.ts';
import { Body, ForbiddenException, Controller, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';

import { agentPreview, previewRequest } from '../../../../libs/contracts/agents.ts';
import { agentPreviews } from '../../../../libs/db/schema.ts';
import { channelAccess, ensureWriter, one } from '../access/permissions.ts';
import { db } from '../database.ts';
import { requireUser } from '../identity/auth.ts';
import { simulate } from '../providers/simulation.ts';
import { agentInput, currentPreview } from './context.ts';
import { calculate } from '../billing/ledger.ts';

@Controller('api/v1/channels/:channelId/entries/:entryId/preview')
export class PreviewController {
  @Post()
  async create(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('entryId') entryId: string,
    @Body() body: unknown,
  ) {
    const { id: userId, sessionId } = await requireUser(req);
    const data = previewRequest.parse(body);
    const verified = await loadFiles(userId, channelId, data);
    if (verified?.pin) await rememberCheck(db, channelId, verified.pin);
    const selection = { ...data, userId, sessionId, github: verified?.pin ?? null };
    return db.transaction(
      async (tx) => {
        const { projectId, role } = await channelAccess(userId, channelId, tx);
        ensureWriter(role);

        const input = await agentInput(tx, projectId, channelId, entryId, selection, 'start', verified);
        const quote = await calculate(tx, input, projectId);
        const tool = input.sources.find((s) => s.kind === 'mcp');
        const expiresAt = new Date(
          Math.min(Date.now() + 5 * 60_000, tool ? Date.parse(tool.expiresAt) : Infinity),
        );
        const { id } = one(
          await tx
            .insert(agentPreviews)
            .values({
              projectId,
              channelId,
              entryId,
              expiresAt,
              quote,
              ...selection,
            })
            .returning({ id: agentPreviews.id }),
        );
        return agentPreview.parse({
          ...input,
          id,
          expiresAt: expiresAt.toISOString(),
          maximumCost: quote.maximumCost,
          quote,
        });
      },
      { isolationLevel: 'repeatable read' },
    );
  }

  @Post(':id/simulate')
  async simulate(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('entryId') entryId: string,
    @Param('id') id: string,
  ) {
    const person = await requireUser(req);
    const verified = await previewFiles(person, id, channelId);
    const { input } = await db.transaction(
      async (tx) => {
        ensureWriter((await channelAccess(person.id, channelId, tx)).role);
        return currentPreview(tx, person, channelId, id, entryId, verified);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    if (input.profile.connection.key !== 'simulation' || input.propose || input.stepTitle)
      throw new ForbiddenException();
    return simulate(input);
  }
}
