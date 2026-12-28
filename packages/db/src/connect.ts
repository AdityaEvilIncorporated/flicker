import { recordId } from '@flicker/schemas';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

/** Build this from the signed-in session on the server. Never from anything the browser sent. */
export interface TenantSession {
  readonly tenantId: string;
}
export interface UserSession {
  readonly userId: string;
}

export type Tx = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];

export interface TenantOptions {
  /**
   * Everything read is as it was at one moment, however long `work` takes, and nothing can be
   * changed. For reading many tables that must agree, such as the owner's download.
   */
  readonly snapshot?: boolean;
}

export interface Database {
  /**
   * Runs `work` in one transaction that sees only this restaurant's rows. If any query in it fails,
   * nothing is saved and this rejects, even if `work` caught the error. For a failure you expect,
   * use `ON CONFLICT` or an inner `tx.transaction`.
   */
  withTenant<T>(
    session: TenantSession,
    work: (tx: Tx) => Promise<T>,
    options?: TenantOptions,
  ): Promise<T>;
  /** Sign-in only: sees the memberships of this person. */
  withUser<T>(session: UserSession, work: (tx: Tx) => Promise<T>): Promise<T>;
  /** Sees no restaurant's rows, apart from the list of ids that background jobs may read. */
  withoutTenant<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/**
 * Opens a pool for one role. The pool itself is not handed out, so every query runs in a
 * transaction that has the restaurant set. Never call another service inside `work` (L-067).
 */
export function openDatabase(url: string, options: { max?: number } = {}): Database {
  const pool = new pg.Pool({
    connectionString: url,
    max: options.max ?? 5,
    connectionTimeoutMillis: 5_000,
  });
  // Postgres may close a connection at any moment. Unheard, that error stops the whole server, so
  // every connection has a listener for life: the pool takes its own away while one is in use.
  pool.on('error', () => undefined);
  pool.on('connect', (client) => void client.on('error', () => undefined));

  async function run<T>(
    tenantId: string,
    userId: string,
    work: (tx: Tx) => Promise<T>,
    { snapshot = false }: TenantOptions = {},
  ) {
    const client = await pool.connect();
    let open = true;
    let clean = false;
    const guarded = {
      query: async (query: string | pg.QueryConfig, values?: unknown[]) => {
        // Sent now, it could land in another restaurant's transaction.
        if (!open) throw new Error('This transaction has already ended');
        const result = await client.query(query, values);
        // After a failed query Postgres answers COMMIT by undoing everything, without an error.
        const text = typeof query === 'string' ? query : query.text;
        if (text.toLowerCase() === 'commit' && result.command !== 'COMMIT') {
          throw new Error('Nothing was saved, because a query in this transaction failed');
        }
        return result;
      },
    } as unknown as pg.PoolClient;
    try {
      const result = await drizzle(guarded).transaction(
        async (tx) => {
          await tx.execute(
            sql`SELECT set_config('app.tenant_id', ${tenantId}, true), set_config('app.user_id', ${userId}, true)`,
          );
          return work(tx);
        },
        snapshot ? { isolationLevel: 'repeatable read', accessMode: 'read only' } : undefined,
      );
      clean = true;
      return result;
    } finally {
      open = false;
      // After an error, close the connection rather than guess what state it is in.
      client.release(!clean);
    }
  }

  return {
    withTenant: async (session, work, options) =>
      run(recordId.parse(session.tenantId), '', work, options),
    withUser: async (session, work) => run('', recordId.parse(session.userId), work),
    withoutTenant: (work) => run('', '', work),
    close: () => pool.end(),
  };
}
