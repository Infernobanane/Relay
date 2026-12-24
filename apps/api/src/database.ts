import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { env } from './config.ts';

const pool = new Pool({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000 });
export const db = drizzle(pool);
export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function initialize() {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock(431600)');
    await migrate(drizzle(client), { migrationsFolder: 'libs/db/migrations' });
  } finally {
    client.release(true);
  }
}
