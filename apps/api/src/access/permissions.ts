import { ForbiddenException, NotFoundException, ConflictException } from '@nestjs/common';
import { eq, and, or, isNotNull } from 'drizzle-orm';
import { channels, channelMembers, members } from '../../../../libs/db/schema.ts';
import { id, type Role } from '../../../../libs/contracts/relay.ts';
import { db, type Transaction } from '../database.ts';

export function checkId(value: string) {
  if (!id.safeParse(value).success) throw new NotFoundException();
  return value;
}
export function one<T>(rows: T[]): T {
  if (!rows[0]) throw new NotFoundException();
  return rows[0];
}
export function ensureLead(role: Role) {
  if (role !== 'lead') throw new ForbiddenException();
}
export function ensureWriter(role: Role) {
  if (role === 'guest') throw new ForbiddenException();
}
export function conflict(): never {
  throw new ConflictException('Der Stand hat sich geändert. Bitte neu laden.');
}
export async function projectRole(
  userId: string,
  projectId: string,
  store: Transaction | typeof db = db,
) {
  return one(
    await store
      .select()
      .from(members)
      .where(and(eq(members.userId, userId), eq(members.projectId, checkId(projectId)))),
  ).role;
}
export function visibleChannels(userId: string, store: Transaction | typeof db = db) {
  return store
    .select({
      id: channels.id,
      name: channels.name,
      private: channels.private,
      projectId: channels.projectId,
      role: members.role,
    })
    .from(channels)
    .innerJoin(members, and(eq(members.projectId, channels.projectId), eq(members.userId, userId)))
    .leftJoin(
      channelMembers,
      and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, userId)),
    );
}
export const visible = or(eq(channels.private, false), isNotNull(channelMembers.userId));
export async function channelAccess(
  userId: string,
  channelId: string,
  store: Transaction | typeof db = db,
) {
  return one(
    await visibleChannels(userId, store).where(and(eq(channels.id, checkId(channelId)), visible)),
  );
}
