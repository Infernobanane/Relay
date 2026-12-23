import { randomUUID } from 'node:crypto';
import { writeFile, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  Controller,
  Get,
  Post,
  Param,
  Req,
  Res,
  Query,
  UnsupportedMediaTypeException,
  PayloadTooLargeException,
  BadRequestException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { fileTypeFromFile } from 'file-type';
import sharp from 'sharp';
import { parseFile, TrackType } from 'music-metadata';
import { eq, and, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { attachments } from '../../../../libs/db/schema.ts';
import { mediaRoot } from '../config.ts';
import { db } from '../database.ts';
import { requireUser } from '../identity/auth.ts';
import { one, channelAccess, checkId, ensureWriter } from '../access/permissions.ts';

async function verify(path: string) {
  const type = await fileTypeFromFile(path);
  if (!type) throw new UnsupportedMediaTypeException();
  if (['image/png', 'image/jpeg', 'image/webp'].includes(type.mime)) {
    await sharp(path, { limitInputPixels: 32000000, failOn: 'warning' }).resize(1, 1).toBuffer();
  } else if (['video/mp4', 'video/webm'].includes(type.mime)) {
    const info = await parseFile(path, { skipCovers: true });
    if (!info.format.trackInfo.some((track) => track.type === TrackType.video))
      throw new UnsupportedMediaTypeException();
  } else throw new UnsupportedMediaTypeException();
  return type.mime;
}

@Controller('api/v1')
export class MediaController {
  @Post('channels/:channelId/uploads')
  async upload(
    @Req() req: Request,
    @Param('channelId') channelId: string,
    @Query('name') filename: unknown,
  ) {
    const { id: userId } = await requireUser(req);
    const { projectId, role } = await channelAccess(userId, channelId);
    ensureWriter(role);
    const name = z.string().trim().min(1).max(255).parse(filename);
    const size = Number(req.headers['content-length']);
    if (!Number.isInteger(size) || size <= 0 || size > 64 * 1024 * 1024)
      throw new PayloadTooLargeException();
    const id = randomUUID(),
      path = join(mediaRoot, id);
    try {
      await writeFile(path, req, { flag: 'wx', mode: 0o600 });
      if ((await stat(path)).size !== size) throw new BadRequestException();
      const mime = await verify(path).catch(() => {
        throw new UnsupportedMediaTypeException('Ungültige Bild- oder Videodatei.');
      });
      ensureWriter((await channelAccess(userId, channelId)).role);
      await db.insert(attachments).values({ id, projectId, channelId, userId, name, mime, size });
      return { id, name, mime, size };
    } catch (error) {
      await unlink(path).catch(() => undefined);
      throw error;
    }
  }

  @Get('attachments/:id')
  async read(@Req() req: Request, @Res() res: Response, @Param('id') id: string) {
    const person = await requireUser(req);
    const file = one(
      await db
        .select()
        .from(attachments)
        .where(and(eq(attachments.id, checkId(id)), isNotNull(attachments.messageId))),
    );
    await channelAccess(person.id, file.channelId);
    res.type(file.mime).sendFile(join(mediaRoot, file.id), {
      cacheControl: false,
      lastModified: false,
      acceptRanges: true,
    });
  }
}
