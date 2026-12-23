import { Body, Controller, Param, Patch, Req, BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { entries } from '../../../../libs/db/schema.ts';
import { updateEntry } from '../../../../libs/contracts/relay.ts';
import { db } from '../database.ts';
import {
  channelAccess,
  ensureWriter,
  ensureLead,
  one,
  conflict,
  checkId,
} from '../access/permissions.ts';
import { requireUser } from '../identity/auth.ts';
import { notify } from '../chat/live.ts';

@Controller('api/v1/channels/:channelId/entries')
export class EntriesController {
  @Patch(':id')
  async change(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const data = updateEntry.parse(body);
    const { id: userId } = await requireUser(req);
    const { role } = await channelAccess(userId, channelId);
    ensureWriter(role);
    const match = and(eq(entries.id, checkId(id)), eq(entries.channelId, channelId));
    const entry = one(await db.select().from(entries).where(match));
    if (entry.kind === 'knowledge') {
      ensureLead(role);
      if (!data.confirm || data.done !== undefined || data.assigneeId !== undefined)
        throw new BadRequestException();
    } else {
      if (data.confirm) throw new BadRequestException();
      if (data.assigneeId) ensureWriter((await channelAccess(data.assigneeId, channelId)).role);
    }
    const updated = await db
      .update(entries)
      .set(
        data.confirm
          ? { approvedBy: userId, done: true }
          : { assigneeId: data.assigneeId, done: data.done ?? entry.done },
      )
      .where(and(match, eq(entries.revision, data.revision)))
      .returning();
    if (!updated.length) conflict();
    notify(channelId);
    return { ok: true };
  }
}
