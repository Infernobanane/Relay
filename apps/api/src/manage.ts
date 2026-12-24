import { randomBytes } from 'node:crypto';
import { eq, and } from 'drizzle-orm';
import { account, user, session } from '../../../libs/db/schema.ts';
import { db, initialize } from './database.ts';
import { auth } from './identity/auth.ts';

if (process.argv[2] !== 'reset-owner' || !process.stdout.isTTY || !process.argv[3]) {
  console.error('Nur im lokalen Terminal mit reset-owner und der Owner-E-Mail ausführen.');
  process.exit(1);
}
await initialize();
const password = randomBytes(24).toString('base64url');
const hash = await (await auth().$context).password.hash(password);
await db.transaction(async (tx) => {
  const [owner] = await tx
    .select()
    .from(user)
    .where(and(eq(user.email, process.argv[3]?.toLowerCase() ?? ''), eq(user.owner, true)));
  if (!owner) throw new Error('Owner nicht gefunden');
  const rows = await tx
    .update(account)
    .set({ password: hash })
    .where(and(eq(account.userId, owner.id), eq(account.providerId, 'credential')))
    .returning({ id: account.id });
  if (rows.length !== 1) throw new Error('Konto nicht eindeutig');
  await tx.delete(session).where(eq(session.userId, owner.id));
});
console.log('Alle Sitzungen beendet. Neues Owner-Passwort: ' + password);
await db.$client.end();
