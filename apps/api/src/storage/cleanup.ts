import { expireRequests } from '../mcp/server/controller.ts';
import { cleanupTools } from '../mcp/calls.ts';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { and, isNull, lt } from 'drizzle-orm';
import { agentPreviews, attachments, integrationSecrets } from '../../../../libs/db/schema.ts';
import { db } from '../database.ts';
import { mediaRoot } from '../config.ts';

// DELETE locks the same row as attaching a file. Never unlink a claimed upload.
async function discardDrafts() {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const expired = await db
    .delete(attachments)
    .where(and(isNull(attachments.messageId), lt(attachments.createdAt, cutoff)))
    .returning({ id: attachments.id });
  for (const { id } of expired) {
    await unlink(join(mediaRoot, id)).catch(() =>
      console.warn('Nicht verknüpfte Datei konnte nicht entfernt werden.'),
    );
  }
}
export function scheduleCleanup() {
  const run = () => {
    void discardDrafts().catch(() => console.warn('Medienbereinigung fehlgeschlagen.'));
    void db
      .delete(agentPreviews)
      .where(lt(agentPreviews.expiresAt, new Date()))
      .catch(() => console.warn('Bereinigung der Vorschauen fehlgeschlagen.'));
  };
  const expire = () =>
    void Promise.all([
      cleanupTools(),
      expireRequests(),
      db.delete(integrationSecrets).where(lt(integrationSecrets.expiresAt, new Date())),
    ]).catch(() => console.warn('Bereinigung der Werkzeugaufrufe fehlgeschlagen.'));
  expire();
  setInterval(expire, 60000).unref();
  run();
  setInterval(run, 3600000).unref();
}
