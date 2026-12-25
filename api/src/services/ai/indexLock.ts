import { Client } from 'pg';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';

/** Arbitrary, but fixed: every process that indexes this database must use the same key. */
const INDEX_LOCK_KEY = 726_001;

export interface IndexLock {
  release: () => Promise<void>;
}

/**
 * Takes the database-wide "an index run is in progress" lock, or returns
 * `null` if another run holds it. It is a Postgres session lock, so it covers
 * both the API and `npm run ai:index`, and Postgres frees it by itself when
 * the process holding it dies. The lock needs its own connection: pooled ones
 * are shared between queries.
 */
export async function acquireIndexLock(): Promise<IndexLock | null> {
  const client = new Client({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    database: env.db.name,
    keepAlive: true,
  });
  // Without a listener a dropped connection would crash the process.
  client.on('error', (err) => logger.warn({ err }, 'ai indexLock: lock connection lost'));

  try {
    await client.connect();
    const { rows } = await client.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock($1) AS acquired', [
      INDEX_LOCK_KEY,
    ]);
    if (rows[0]?.acquired) return { release: () => client.end() };
  } catch (err) {
    await client.end().catch(() => undefined);
    throw err;
  }
  await client.end();
  return null;
}
