import { eq } from 'drizzle-orm';
import { channels, messages } from '../../../../libs/db/schema.ts';
import { one } from '../access/permissions.ts';
import type { Transaction } from '../database.ts';

type Author =
  | { origin: 'human'; userId: string; clientMessageId: string }
  | { origin: 'desktop'; desktopId: string; desktopModel: string; clientMessageId: string }
  | { origin: 'mcp'; chatLinkId: string; clientMessageId: string }
  | { origin: 'agent'; jobId: string };

// Hold this lock through authorization and commit. Feed cursors must follow
// commit order even when a worker and a browser write at the same time.
export async function lockChannel(tx: Transaction, id: string) {
  return one(await tx.select().from(channels).where(eq(channels.id, id)).for('update'));
}

export async function appendMessage(
  tx: Transaction,
  channel: Awaited<ReturnType<typeof lockChannel>>,
  author: Author,
  body: string,
) {
  const { id: channelId, projectId } = channel;
  const position = channel.position + 1;
  await tx.update(channels).set({ position }).where(eq(channels.id, channelId));
  return one(
    await tx
      .insert(messages)
      .values({ projectId, channelId, position, body, ...author })
      .returning(),
  );
}
