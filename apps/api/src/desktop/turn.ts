import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { desktops } from '../../../../libs/db/schema.ts';
import {
  type DesktopTurn,
  type DeviceEvent,
  type StopReason,
} from '../../../../libs/contracts/desktop.ts';
import type { Transaction } from '../database.ts';
import { conflict } from '../access/permissions.ts';
import { digest } from '../identity/auth.ts';
import { appendMessage, lockChannel } from '../chat/append-message.ts';
import { activeSession, online, expired, transcript, type Device } from './channel.ts';

// A turn is handed out exactly once. A missing acknowledgement can mean that
// a local program has already changed data, so never requeue on disconnect.
export async function advance(tx: Transaction, row: Device, event: DeviceEvent) {
  const where = eq(desktops.id, row.id);
  const seenAt = new Date();
  const idle = { type: 'idle' };
  const cancel = { type: 'cancel' };
  const save = async (turn: DesktopTurn | null, reply: unknown, error: StopReason | null = null) => {
    await tx.update(desktops).set({ seenAt, turn, error }).where(where);
    return { reply, refresh: true };
  };
  if (event.type === 'hello') {
    const inventory = { models: event.models, tools: event.tools };
    const valid =
      row.model &&
      event.models.some((m) => m.id === row.model) &&
      row.enabled.every((id) => event.tools.some((t) => t.id === id));
    const interrupted = !!row.turn?.lease;
    await tx
      .update(desktops)
      .set({
        inventory,
        seenAt,
        model: valid ? row.model : null,
        enabled: valid ? row.enabled : [],
        turn: valid && !interrupted ? row.turn : null,
        error: interrupted ? 'connection' : null,
      })
      .where(where);
    return { reply: idle, refresh: true };
  }
  async function heartbeat() {
    if (Date.now() - row.seenAt.getTime() > 5000) await tx.update(desktops).set({ seenAt }).where(where);
    return { reply: idle, refresh: !online(row) };
  }
  const turn = row.turn;
  if (!turn || !row.model)
    return event.type === 'poll' ? heartbeat() : { reply: cancel, refresh: false };
  if (expired(row)) return save(null, cancel, 'timeout');
  if (!(await activeSession(tx, row.userId, turn.sessionId))) return save(null, cancel, 'interrupted');
  if (event.type === 'poll') {
    if (turn.lease) return heartbeat();
    const lease = randomBytes(32).toString('base64url');
    const context = await transcript(tx, row, turn);
    return save(
      { ...turn, lease: digest(lease) },
      {
        type: 'work',
        turn: turn.id,
        lease,
        context,
        model: row.model,
        enabled: row.enabled,
        instructions: row.instructions,
      },
    );
  }
  if (turn.id !== event.turn || turn.lease !== digest(event.lease))
    return { reply: cancel, refresh: false };
  if (event.type === 'failed') return save(null, idle, event.reason);
  if (event.type === 'ask') {
    if (turn.pending || turn.calls.length >= 8 || !row.enabled.includes(event.request.tool)) conflict();
    turn.pending = event.request;
    return save(turn, idle);
  }
  if (event.type === 'update') {
    const changed = turn.text !== event.text;
    turn.text = event.text;
    if (turn.pending && turn.decision) {
      const request = turn.pending;
      const decision = turn.decision;
      const tool = row.inventory.tools.find((t) => t.id === request.tool);
      if (!tool || !row.enabled.includes(request.tool)) conflict();
      turn.calls.push(
        tool.server + ' · ' + tool.name + (decision === 'deny' ? ' · abgelehnt' : ' · freigegeben'),
      );
      delete turn.pending;
      delete turn.decision;
      return save(turn, { type: 'decision', request: request.id, decision });
    }
    return changed ? save(turn, idle) : heartbeat();
  }
  if (turn.pending) conflict();
  const channel = await lockChannel(tx, row.channelId);
  await appendMessage(
    tx,
    channel,
    { origin: 'desktop', desktopId: row.id, desktopModel: row.model, clientMessageId: turn.id },
    event.text,
  );
  return save(null, idle);
}
