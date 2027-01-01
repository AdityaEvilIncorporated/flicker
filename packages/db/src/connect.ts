import { AsyncLocalStorage } from 'node:async_hooks';
import { recordId } from '@flicker/schemas';
import { eq, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { publicCodes } from './data';

/** Build this from the signed-in session on the server. Never from anything the browser sent. */
export interface TenantSession {
  readonly tenantId: string;
  /**
   * The outlet where this happens: the device's, or the one an owner chose. The database then shows and
   * changes only what belongs to it. Left out, every outlet.
   */
  readonly outletId?: string | undefined;
}
/** What a scanned code opens. */
export interface PublicPlace extends TenantSession {
  readonly placeId: string;
  readonly codeId: string;
}
export interface UserSession {
  readonly userId: string;
}

/** 16 letters and digits, without the ones that look alike (i, l, o, u). */
export const PUBLIC_CODE_RE = /^[0-9a-hjkmnp-tv-z]{16}$/;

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
   * use `ON CONFLICT` or an inner `tx.transaction`. While an inner one is open, only its own work may
   * use the connection: anything beside it would be undone with it. That fails too, and saves nothing.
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
  /**
   * The only way to find a restaurant for someone who is not signed in. The database shows the row
   * of this one code and no other. Undefined for a code that is unknown, retired or not a code.
   */
  findPublicPlace(code: string): Promise<PublicPlace | undefined>;
  close(): Promise<void>;
}

/** An inner transaction, or the outer one, and those open on the same connection, innermost last. */
interface Part {
  readonly open: Part[];
}
const currentPart = new AsyncLocalStorage<Part>();

/**
 * One connection has one line of inner transactions. A query sent beside one would silently belong
 * to it, and be undone with it, so it is refused, and so is saving what is left.
 */
function partsOfOneTransaction() {
  const open: Part[] = [];
  const outer: Part = { open };
  open.push(outer);
  let mixed = false;

  const inside = <T>(part: Part, work: () => Promise<T>) => currentPart.run(part, work);
  const check = () => {
    const store = currentPart.getStore();
    if ((store?.open === open ? store : outer) === open.at(-1)) return;
    mixed = true;
    throw new Error(
      'A query ran beside an inner transaction or a call to another dock. Await each one first',
    );
  };
  /** Makes each inner transaction of `tx`, at any depth, a part of its own. */
  const divide = (tx: Tx): Tx => {
    const begin = tx.transaction.bind(tx);
    tx.transaction = async (work) => {
      check();
      const part: Part = { open };
      open.push(part);
      try {
        return await inside(part, () => begin((inner) => work(divide(inner))));
      } finally {
        // Any that are still open inside it end with it.
        if (open.at(-1) !== part) mixed = true;
        const at = open.indexOf(part);
        if (at > 0) open.splice(at);
      }
    };
    return tx;
  };
  return {
    check,
    isMixed: () => mixed,
    run: <T>(tx: Tx, work: (tx: Tx) => Promise<T>) => inside(outer, () => work(divide(tx))),
  };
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
    outletId: string,
    userId: string,
    work: (tx: Tx) => Promise<T>,
    { snapshot = false }: TenantOptions = {},
  ) {
    const client = await pool.connect();
    let open = true;
    let clean = false;
    const parts = partsOfOneTransaction();
    const guarded = {
      query: async (query: string | pg.QueryConfig, values?: unknown[]) => {
        const text = (typeof query === 'string' ? query : query.text).toLowerCase();
        if (text === 'rollback') {
          // Undoing everything is always right. What is still running may send nothing after it.
          open = false;
          return client.query(query, values);
        }
        // Sent now, it could land in another restaurant's transaction.
        if (!open) throw new Error('This transaction has already ended');
        parts.check();
        if (text === 'commit' && parts.isMixed()) {
          throw new Error('Nothing was saved, because a query ran beside an inner transaction');
        }
        const result = await client.query(query, values);
        // After a failed query Postgres answers COMMIT by undoing everything, without an error.
        if (text === 'commit' && result.command !== 'COMMIT') {
          throw new Error('Nothing was saved, because a query in this transaction failed');
        }
        return result;
      },
    } as unknown as pg.PoolClient;
    try {
      const result = await drizzle(guarded).transaction(
        async (tx) => {
          await tx.execute(
            sql`SELECT set_config('app.tenant_id', ${tenantId}, true), set_config('app.outlet_id', ${outletId}, true), set_config('app.user_id', ${userId}, true)`,
          );
          return parts.run(tx, work);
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
      run(
        recordId.parse(session.tenantId),
        session.outletId === undefined ? '' : recordId.parse(session.outletId),
        '',
        work,
        options,
      ),
    withUser: async (session, work) => run('', '', recordId.parse(session.userId), work),
    withoutTenant: (work) => run('', '', '', work),
    findPublicPlace: async (code) => {
      if (!PUBLIC_CODE_RE.test(code)) return undefined;
      return run('', '', '', async (tx) => {
        // Goes out as a parameter and ends with this transaction, like the restaurant.
        await tx.execute(sql`SELECT set_config('app.public_code', ${code}, true)`);
        const found = await tx
          .select({
            tenantId: publicCodes.tenantId,
            placeId: publicCodes.placeId,
            codeId: publicCodes.id,
            outletId: publicCodes.outletId,
          })
          .from(publicCodes)
          .where(eq(publicCodes.code, code))
          .limit(2);
        const [place] = found;
        if (place === undefined || found.length > 1) return undefined;
        const { outletId, ...rest } = place;
        return outletId === null ? rest : { ...rest, outletId };
      });
    },
    close: () => pool.end(),
  };
}
