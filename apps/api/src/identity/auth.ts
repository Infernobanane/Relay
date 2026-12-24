import { createHash, randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { IncomingMessage } from 'node:http';
import { eq } from 'drizzle-orm';
import { UnauthorizedException } from '@nestjs/common';
import { user, session, account, verification } from '../../../../libs/db/schema.ts';
import { db, type Transaction } from '../database.ts';
import { env, address } from '../config.ts';

const createAuth = () =>
  betterAuth({
    database: drizzleAdapter(db, { provider: 'pg', schema: { user, session, account, verification } }),
    baseURL: address.origin,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: address.origins,
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    advanced: {
      useSecureCookies: !address.local,
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', path: address.prefix || '/' },
    },
    session: { cookieCache: { enabled: false } },
    databaseHooks: {
      session: {
        create: {
          before: async (data) => {
            const [found] = await db.select().from(user).where(eq(user.id, data.userId));
            if (!found || found.blocked) return false;
            return { data };
          },
        },
      },
    },
  });
let active: { url: string; auth: ReturnType<typeof createAuth> } | undefined;
export function auth() {
  if (active?.url !== address.url) active = { url: address.url, auth: createAuth() };
  return active.auth;
}
export function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
export async function createAccount(
  tx: Transaction,
  email: string,
  name: string,
  password: string,
  owner = false,
) {
  const hash = await (await auth().$context).password.hash(password);
  const id = randomUUID();
  await tx.insert(user).values({ id, email, name, owner });
  await tx
    .insert(account)
    .values({ id: randomUUID(), accountId: id, userId: id, providerId: 'credential', password: hash });
  return id;
}
export async function current(req: IncomingMessage) {
  const login = await auth().api.getSession({
    headers: fromNodeHeaders(req.headers),
    query: { disableRefresh: true },
  });
  if (!login) return null;
  const [person] = await db.select().from(user).where(eq(user.id, login.user.id));
  if (!person || person.blocked) return null;
  return { ...person, sessionId: login.session.id };
}
export async function requireUser(req: IncomingMessage) {
  const person = await current(req);
  if (!person) throw new UnauthorizedException();
  return person;
}
