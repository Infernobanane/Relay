import { randomBytes } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { desktops as devices } from '../../../../libs/db/schema.ts';
import {
  desktopPair,
  desktopConfig,
  deviceEvent,
  deviceReply,
  settingsAction,
  inventory,
} from '../../../../libs/contracts/desktop.ts';
import { db } from '../database.ts';
import { checkId, conflict } from '../access/permissions.ts';
import { lockChannel } from '../chat/append-message.ts';
import { notify } from '../chat/live.ts';
import { address } from '../config.ts';
import { requireUser, digest } from '../identity/auth.ts';
import { keep, readSecret } from '../identity/secrets.ts';
import { allowed, activeSession, current, online, expired } from './channel.ts';
import { advance } from './turn.ts';

const ticket = z.object({ hash: z.string(), userId: z.string(), sessionId: z.string() });
const key = (id: string) => 'desktop:pair:' + id;

@Controller('api/v1/channels/:channelId/desktop')
export class DesktopController {
  @Get()
  async settings(@Req() req: Request, @Param('channelId') channelId: string) {
    const who = await requireUser(req);
    return db.transaction(async (tx) => {
      await allowed(tx, who.id, channelId);
      const [row] = await tx.select().from(devices).where(current(channelId));
      if (row && row.userId !== who.id) throw new ForbiddenException();
      return desktopConfig.parse({
        endpoint: address.url,
        device: row
          ? {
              ...row.inventory,
              id: row.id,
              model: row.model,
              enabled: row.enabled,
              instructions: row.instructions,
              busy: !!row.turn && !expired(row),
              online: online(row),
            }
          : null,
      });
    });
  }
  @Post()
  async action(@Req() req: Request, @Param('channelId') channelId: string, @Body() body: unknown) {
    const data = settingsAction.parse(body);
    const who = await requireUser(req);
    const result = await db.transaction(async (tx) => {
      await allowed(tx, who.id, channelId);
      const channel = await lockChannel(tx, channelId);
      const [row] = await tx.select().from(devices).where(current(channelId)).for('update');
      if (data.type === 'pair') {
        if (row) conflict();
        const code = randomBytes(32).toString('base64url');
        await keep(
          tx,
          key(channelId),
          { hash: digest(code), userId: who.id, sessionId: who.sessionId },
          new Date(Date.now() + 600000),
        );
        return { code: channelId + '.' + code };
      }
      if (!row || row.id !== data.id || row.userId !== who.id) conflict();
      const where = eq(devices.id, row.id);
      if (data.type === 'revoke') {
        await tx
          .update(devices)
          .set({ revokedAt: new Date(), turn: null, enabled: [], instructions: '' })
          .where(where);
      } else if (data.type === 'configure' || data.type === 'reset') {
        if (row.turn && !expired(row)) conflict();
        const after = !row.model || data.type === 'reset' ? channel.position : row.after;
        if (data.type === 'configure') {
          if (
            !row.inventory.models.some((m) => m.id === data.model) ||
            data.enabled.some((id) => !row.inventory.tools.some((t) => t.id === id))
          )
            conflict();
          await tx
            .update(devices)
            .set({
              model: data.model,
              enabled: data.enabled,
              instructions: data.instructions,
              after,
              turn: null,
              error: null,
            })
            .where(where);
        } else await tx.update(devices).set({ after, turn: null, error: null }).where(where);
      } else {
        const turn = row.turn;
        if (!turn || turn.id !== data.turn) conflict();
        if (data.type === 'stop')
          await tx.update(devices).set({ turn: null, error: 'stopped' }).where(where);
        else {
          if (expired(row) || turn.pending?.id !== data.request || turn.decision) conflict();
          await tx
            .update(devices)
            .set({ turn: { ...turn, decision: data.decision } })
            .where(where);
        }
      }
      return { ok: true };
    });
    notify(channelId);
    return result;
  }
}

// Device requests never authenticate with a web session or accept model credentials.
@Controller('api/v1/desktop')
export class DeviceController {
  @Post('pair')
  async pair(@Body() body: unknown) {
    const { channelId, code, token, ...info } = desktopPair.parse(body);
    await db.transaction(async (tx) => {
      const channel = await lockChannel(tx, checkId(channelId));
      const data = await readSecret(tx, key(channelId), ticket, true);
      if (!data || data.hash !== digest(code) || !(await activeSession(tx, data.userId, data.sessionId)))
        throw new ForbiddenException();
      await allowed(tx, data.userId, channelId);
      await tx.insert(devices).values({
        channelId,
        projectId: channel.projectId,
        userId: data.userId,
        tokenHash: digest(token),
        after: channel.position,
        inventory: inventory.parse(info),
      });
    });
    notify(channelId);
    return { ok: true };
  }
  @Post('sync')
  async sync(@Req() req: Request, @Body() body: unknown) {
    const token = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw new UnauthorizedException();
    const event = deviceEvent.parse(body);
    const result = await db.transaction(async (tx) => {
      const match = and(eq(devices.tokenHash, digest(token)), isNull(devices.revokedAt));
      // Consistent lock order with the composer and revoke.
      if (event.type === 'done') {
        const [device] = await tx.select({ channelId: devices.channelId }).from(devices).where(match);
        if (!device) throw new UnauthorizedException();
        await lockChannel(tx, device.channelId);
      }
      const [row] = await tx.select().from(devices).where(match).for('update');
      if (!row) throw new UnauthorizedException();
      await allowed(tx, row.userId, row.channelId);
      const result = await advance(tx, row, event);
      return { reply: deviceReply.parse(result.reply), refresh: result.refresh ? row.channelId : null };
    });
    if (result.refresh) notify(result.refresh);
    return result.reply;
  }
}
