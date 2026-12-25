import { randomUUID } from 'node:crypto';
import { writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  PayloadTooLargeException,
  Post,
  Req,
  Res,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { and, eq, gt, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { avatarLimit, id, named, securityChange } from '../../../../libs/contracts/relay.ts';
import { account, members, session, user } from '../../../../libs/db/schema.ts';
import { db } from '../database.ts';
import { mediaRoot } from '../config.ts';
import { checkId, one } from '../access/permissions.ts';
import { disconnect, notifyTeam } from '../chat/live.ts';
import { auth, requireUser } from './auth.ts';
import { openCredentials } from './credentials.ts';

const avatarPath = (key: string) => join(mediaRoot, 'avatar-' + checkId(key) + '.webp');
async function thumbnail(req: Request) {
  // A tunnel may stream the request without Content-Length. Bound the bytes
  // actually read before handing the file to the decoder.
  if (Number(req.headers['content-length']) > avatarLimit) throw new PayloadTooLargeException();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) throw new UnsupportedMediaTypeException();
    size += chunk.length;
    if (size > avatarLimit) throw new PayloadTooLargeException();
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks, size);
  try {
    const type = await fileTypeFromBuffer(data);
    if (!type || !['image/png', 'image/jpeg', 'image/webp'].includes(type.mime))
      throw new UnsupportedMediaTypeException();
    return await sharp(data, { limitInputPixels: 24000000, failOn: 'warning' })
      .rotate()
      .resize(192, 192, { fit: 'cover' })
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    throw new UnsupportedMediaTypeException();
  }
}

async function replaceAvatar(userId: string, data?: Buffer) {
  const key = data ? randomUUID() : null;
  if (key && data) await writeFile(avatarPath(key), data, { mode: 0o600, flag: 'wx' });
  let old: string | null;
  try {
    old = await db.transaction(async (tx) => {
      const row = one(
        await tx.select({ image: user.image }).from(user).where(eq(user.id, userId)).for('update'),
      );
      await tx.update(user).set({ image: key }).where(eq(user.id, userId));
      return row.image;
    });
  } catch (error) {
    if (key) await unlink(avatarPath(key)).catch(() => undefined);
    throw error;
  }
  if (old && id.safeParse(old).success)
    await unlink(avatarPath(old)).catch(() =>
      console.warn('Altes Profilbild konnte nicht entfernt werden.'),
    );
  await notifyTeam(userId);
  return { ok: true };
}

@Controller('api/v1')
export class AccountController {
  @Patch('account/name')
  async rename(@Req() req: Request, @Body() body: unknown) {
    const person = await requireUser(req);
    await db.update(user).set(named.parse(body)).where(eq(user.id, person.id));
    await notifyTeam(person.id);
    return { ok: true };
  }

  @Post('account/security')
  async security(@Req() req: Request, @Body() body: unknown) {
    const person = await requireUser(req);
    const change = securityChange.parse(await openCredentials(body, 'account/security'));
    const { password } = await auth().$context;
    const revoked = await db.transaction(async (tx) => {
      const login = one(
        await tx
          .select({ id: account.id, hash: account.password })
          .from(account)
          .where(and(eq(account.userId, person.id), eq(account.providerId, 'credential')))
          .for('update'),
      );
      if (
        !login.hash ||
        !(await password.verify({ hash: login.hash, password: change.currentPassword }))
      )
        throw new ForbiddenException();
      // A concurrent credential change may already have revoked this session.
      one(
        await tx
          .select({ id: session.id })
          .from(session)
          .where(
            and(
              eq(session.id, person.sessionId),
              eq(session.userId, person.id),
              gt(session.expiresAt, new Date()),
            ),
          )
          .for('update'),
      );
      if ('email' in change) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${change.email}))`);
        await tx
          .update(user)
          .set({ email: change.email, emailVerified: false })
          .where(eq(user.id, person.id));
      } else {
        await tx
          .update(account)
          .set({ password: await password.hash(change.newPassword) })
          .where(eq(account.id, login.id));
      }
      return tx
        .delete(session)
        .where(and(eq(session.userId, person.id), ne(session.id, person.sessionId)))
        .returning({ id: session.id });
    });
    for (const other of revoked) disconnect(person.id, other.id);
    return { ok: true };
  }

  @Post('account/avatar')
  async upload(@Req() req: Request) {
    const person = await requireUser(req);
    return replaceAvatar(person.id, await thumbnail(req));
  }

  @Delete('account/avatar')
  async remove(@Req() req: Request) {
    return replaceAvatar((await requireUser(req)).id);
  }

  @Get('avatars/:key')
  async avatar(@Req() req: Request, @Res() res: Response, @Param('key') key: string) {
    const person = await requireUser(req);
    const path = avatarPath(key);
    if (person.image !== key) {
      const viewer = alias(members, 'viewer');
      one(
        await db
          .select({ id: user.id })
          .from(user)
          .innerJoin(members, eq(members.userId, user.id))
          .innerJoin(viewer, eq(viewer.projectId, members.projectId))
          .where(and(eq(viewer.userId, person.id), eq(user.image, key)))
          .limit(1),
      );
    }
    res.type('image/webp').sendFile(path, { cacheControl: false, lastModified: false });
  }
}
