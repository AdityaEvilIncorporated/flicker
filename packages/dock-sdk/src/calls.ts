import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { data, type Database, type TenantSession, type Tx } from '@flicker/db';
import type { Callable, CallAnswer, CallInput, DockCall, DockCallSet } from '@flicker/schemas';
import type { CallDock } from '@flicker/station/events';
import type { DinerVisit } from '@flicker/station/public';
import { can, type Permission, type Principal } from '@flicker/station/staff';
import { and, eq, sql } from 'drizzle-orm';
import type { DockDefinition, DockState } from './manifest';

/** On whose behalf a dock asks. The base sets it, so a dock cannot pretend to ask for someone else. */
export type CallerIdentity =
  | {
      readonly kind: 'staff';
      readonly principal: Principal;
      /**
       * Only for a record made without internet that was held: the manager who accepted it. The base
       * lets it through if either of the two has the right.
       */
      readonly acceptedBy?: Principal;
    }
  | { readonly kind: 'diner'; readonly visit: DinerVisit }
  /** An event handler: the restaurant itself, with no person and no role. */
  | { readonly kind: 'event' };

export interface AnswerContext {
  /** The asking dock's own transaction, if it has one open. Never open another here (L-067). */
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly caller: CallerIdentity;
  /** Asks a third dock, in the same transaction and for the same caller. */
  readonly callDock: CallDock;
}

export interface CallAnswerer<C extends DockCall> {
  /** The right a staff member needs, as on this dock's own routes. Set it if staff may ask. */
  readonly staff?: Permission | 'any_role';
  /**
   * A refusal undoes what this did, and only that. The base remembers the answer to each change, so
   * a repeat never gets here.
   */
  answer(context: AnswerContext, input: CallInput<C>): Promise<CallAnswer<C>>;
}

export interface DockOffer {
  readonly contract: DockCallSet;
  readonly answers: Readonly<Record<string, CallAnswerer<DockCall>>>;
}

/**
 * Ties a dock to its contract from `@flicker/schemas`: one answer for each call in it. Called in two
 * steps, `answerCalls(contract)({ ... })`, so that TypeScript knows the contract while it reads them.
 */
export function answerCalls<const S extends DockCallSet>(contract: S) {
  return (answers: { readonly [K in keyof S]: CallAnswerer<S[K]> }): DockOffer => {
    for (const [name, call] of Object.entries(contract)) {
      const answerer = answers[name];
      if (answerer === undefined) throw new Error(`Nothing answers ${name}`);
      if (call.callers.includes('staff') !== (answerer.staff !== undefined)) {
        throw new Error(`${name}: set the staff right exactly when staff may ask`);
      }
    }
    return { contract, answers: answers as DockOffer['answers'] };
  };
}

export interface CallSource {
  readonly session: TenantSession;
  /** Every dock's switch, read for this request or delivery before any transaction began. */
  readonly states: Readonly<Record<string, DockState>>;
  readonly caller: CallerIdentity;
  /** The transaction to work in, begun by a database from `oneTransactionAtATime`. */
  readonly tx?: Tx;
  /** Without a `tx`, each call has its own transaction from here. */
  readonly db?: Database;
}

export interface DockCalls {
  /** What the dock `askingId` uses to call others. */
  from(askingId: string, source: CallSource): CallDock;
}

const refused = (reason: 'not_available' | 'not_allowed' | 'id_used') =>
  ({ ok: false, refusal: { reason } }) as const;

/** Leaves the inner transaction, so that a refusal keeps nothing of what the call had done. */
class Refused extends Error {
  constructor(readonly answer: unknown) {
    super('The call was refused');
  }
}

/** Connects the mounted docks, without any of them knowing how another works. */
export function createDockCalls(docks: readonly DockDefinition[]): DockCalls {
  const byId = new Map(docks.map((dock) => [dock.manifest.id, dock]));

  /** `asking` ends with the dock that asks now, after those that wait for its answer. */
  function link(asking: readonly string[], source: CallSource, answering?: Unfinished): CallDock {
    const askingId = asking.at(-1) ?? '';
    const manifest = byId.get(askingId)?.manifest;
    if (manifest === undefined) throw new Error(`${askingId} is not mounted`);
    const named = new Set([...manifest.requiresDocks, ...(manifest.usesDocks ?? [])]);

    return <S extends DockCallSet>(dockId: string, contract: S): Callable<S> => {
      if (!named.has(dockId)) {
        throw new Error(`${askingId} must name ${dockId} in requiresDocks or usesDocks`);
      }
      if (asking.includes(dockId)) {
        throw new Error(`${askingId} may not call ${dockId} back while it waits for an answer`);
      }
      const offer = byId.get(dockId)?.offers;
      if (offer !== undefined && offer.contract !== contract) {
        throw new Error(`${askingId} calls ${dockId} with the contract of another dock`);
      }
      const ask = (name: string, call: DockCall) => async (raw: unknown) => {
        const label = `${askingId} asked ${dockId} ${name}`;
        const input = fits(call.input, raw, `${label} with input that is not in the contract`);
        if (!call.callers.includes(source.caller.kind)) return refused('not_allowed');
        const state = source.states[dockId] ?? 'unapproved';
        const answerer = offer?.answers[name];
        // A read-only dock begins nothing. One that asks and is read-only itself was only let in to
        // finish something, so what it asks for belongs to that.
        const works =
          state === 'on' ||
          (state === 'read_only' &&
            (call.finishes === true || source.states[askingId] === 'read_only'));

        const run = async (tx: Tx): Promise<unknown> => {
          if (answerer === undefined || state === 'unapproved') return refused('not_available');
          if (!works && call.whenOff === 'refuses') return refused('not_available');
          if (!hasRight(source.caller, answerer)) return refused('not_allowed');
          const answer = await finishing((mine) =>
            answerer.answer(
              {
                tx,
                session: source.session,
                caller: source.caller,
                callDock: link([...asking, dockId], { ...source, tx }, mine),
              },
              input,
            ),
          );
          return fits(call.answer, answer, `${label} and got an answer not in the contract`);
        };
        return inOwnPart(source, call.changes, (tx) =>
          // Remembered answers come first: what is saved stays saved when the dock is off since.
          call.changes ? once(tx, source, { dockId, name, input }, () => run(tx)) : run(tx),
        );
      };
      const counted = (name: string, call: DockCall) => (raw: unknown) => {
        const begin = async () => {
          const within = answering ?? (source.tx && transaction.getStore());
          if (within !== undefined) return within.add(() => ask(name, call)(raw));
          if (source.tx === undefined) return ask(name, call)(raw);
          throw new Error(`${askingId} must begin its transaction with the database it was given`);
        };
        const answer = begin();
        // If nobody waits for it, its failure must not stop the whole server.
        answer.catch(() => undefined);
        return answer;
      };
      return Object.fromEntries(
        Object.entries(contract).map(([name, call]) => [name, counted(name, call)]),
      ) as Callable<S>;
    };
  }

  return { from: (askingId, source) => link([askingId], source) };
}

/** A mistake in a dock, not in what a person sent, so it must not look like a validation error. */
function fits(schema: DockCall['input'], value: unknown, message: string): unknown {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(message);
  return parsed.data;
}

function hasRight(caller: CallerIdentity, { staff }: CallAnswerer<DockCall>): boolean {
  if (caller.kind !== 'staff') return true;
  if (staff === undefined || staff === 'any_role') return staff !== undefined;
  const { principal, acceptedBy } = caller;
  return can(principal.role, staff) || (acceptedBy !== undefined && can(acceptedBy.role, staff));
}

/** The calls begun in one transaction, or while answering one call. */
class Unfinished {
  open = true;
  readonly #calls = new Set<Promise<unknown>>();

  add<T>(begin: () => Promise<T>): Promise<T> {
    if (!this.open) throw new Error('This call began after the work it belongs to had ended');
    const call = begin().finally(() => this.#calls.delete(call));
    this.#calls.add(call);
    return call;
  }

  /** No more calls. Resolves when those that are still running have ended. */
  async settled(): Promise<void> {
    this.open = false;
    await Promise.allSettled(this.#calls);
  }

  /** Refuses to go on, and so to save, when a call was not waited for. */
  end(): void {
    this.open = false;
    if (this.#calls.size === 0) return;
    throw new Error('Nothing was saved, because a call to another dock was not awaited');
  }
}

async function finishing<T>(work: (mine: Unfinished) => Promise<T>, whole = false): Promise<T> {
  const mine = new Unfinished();
  try {
    const result = await work(mine);
    mine.end();
    return result;
  } catch (err) {
    // One part can only be undone once nothing in it is still running. A whole transaction can be at
    // once, and must be: a call that never ends would hold up the time limit on event handlers.
    if (whole) mine.open = false;
    else await mine.settled();
    throw err;
  }
}

/** The last call begun in each transaction. */
const lastIn = new WeakMap<Tx, Promise<unknown>>();

/**
 * Runs one call in an inner transaction: a refusal or an error undoes only what the call did, and the
 * asking dock may carry on (L-082). A lookup cannot change anything.
 */
async function inOwnPart(
  source: CallSource,
  changes: boolean,
  work: (tx: Tx) => Promise<unknown>,
): Promise<unknown> {
  const part = async (outer: Tx): Promise<unknown> => {
    try {
      return await outer.transaction(async (tx) => {
        // Postgres takes this back when the inner transaction ends.
        if (!changes) await tx.execute('SET TRANSACTION READ ONLY');
        const answer = await work(tx);
        if (!(answer as { ok: boolean }).ok) throw new Refused(answer);
        return answer;
      });
    } catch (err) {
      if (err instanceof Refused) return err.answer;
      throw err;
    }
  };

  const { tx, db, session } = source;
  if (tx === undefined) {
    if (db === undefined) throw new Error('A call needs a transaction or a database');
    return db.withTenant(session, part);
  }
  // Inner transactions of one connection must not overlap, or undoing one undoes the other too.
  const before = lastIn.get(tx);
  const mine = (async () => {
    await before?.catch(() => undefined);
    return part(tx);
  })();
  lastIn.set(tx, mine);
  return mine;
}

/** Longer than anything can wait to be sent again. The row rule for deleting has the same number. */
export const CHANGES_KEPT_DAYS = 400;
/** Each new change clears away up to this many that are older. */
const CLEARED_AT_ONCE = 5;

/**
 * Makes a change once for each `changeId`, however often it is asked for. The row is written first,
 * so a repeat sent at the same moment waits here until the first is saved or undone. A repeat has the
 * same content and the same kind of caller; anything else with that id is refused.
 */
async function once(
  tx: Tx,
  { session, caller }: CallSource,
  asked: { readonly dockId: string; readonly name: string; readonly input: unknown },
  run: () => Promise<unknown>,
): Promise<unknown> {
  const t = data.dockChanges;
  const { dockId, name, input } = asked;
  const { changeId } = input as { changeId: string };
  const request = createHash('sha256')
    .update(`${caller.kind} ${name} ${JSON.stringify(input)}`)
    .digest('hex');
  const [mine] = await tx
    .insert(t)
    .values({ tenantId: session.tenantId, dockId, changeId, request })
    .onConflictDoNothing({ target: [t.tenantId, t.dockId, t.changeId] })
    .returning({ id: t.id });

  if (mine === undefined) {
    const [first] = await tx
      .select({ request: t.request, answer: t.answer })
      .from(t)
      .where(and(eq(t.tenantId, session.tenantId), eq(t.dockId, dockId), eq(t.changeId, changeId)));
    if (first === undefined || first.answer === null) {
      throw new Error(`The first answer of ${dockId} to ${name} is missing`);
    }
    return first.request === request ? first.answer : refused('id_used');
  }

  const answer = await run();
  if (!(answer as { ok: boolean }).ok) return answer;
  const saved = await tx
    .update(t)
    .set({ answer: answer as Record<string, unknown> })
    .where(and(eq(t.tenantId, session.tenantId), eq(t.id, mine.id)))
    .returning({ id: t.id });
  // The asking dock undid something of its own at the same moment, and part of this call with it.
  if (saved.length === 0) throw new Error(`${dockId} ${name} was undone in part. Await each call`);

  // As an array, the rows are chosen once. With IN, Postgres may choose five more for each row.
  await tx.execute(sql`
    DELETE FROM ${t} WHERE ${t.tenantId} = ${session.tenantId} AND ${t.id} = ANY (ARRAY(
      SELECT id FROM ${t}
       WHERE tenant_id = ${session.tenantId}
         AND created_at < now() - make_interval(days => ${CHANGES_KEPT_DAYS})
       ORDER BY created_at LIMIT ${CLEARED_AT_ONCE} FOR UPDATE SKIP LOCKED))`);
  return answer;
}

const transaction = new AsyncLocalStorage<Unfinished>();

/**
 * The database as docks get it, in routes and around event handlers.
 * - A transaction begun inside another would hold a second connection, and a few such requests at
 *   once would wait for each other for ever (L-067). So it is refused.
 * - A transaction with a call that is still running is not saved. Half of that call would be.
 */
export function oneTransactionAtATime(db: Database): Database {
  const alone = <T>(begin: () => Promise<T>): Promise<T> => {
    if (transaction.getStore()?.open === true) {
      return Promise.reject(
        new Error('A transaction is already open here. Work through its tx (L-067)'),
      );
    }
    return begin();
  };
  const inside =
    <T>(work: (tx: Tx) => Promise<T>) =>
    (tx: Tx): Promise<T> =>
      finishing((mine) => transaction.run(mine, () => work(tx)), true);
  return {
    withTenant: (session, work, options) =>
      alone(() => db.withTenant(session, inside(work), options)),
    withUser: (session, work) => alone(() => db.withUser(session, inside(work))),
    withoutTenant: (work) => alone(() => db.withoutTenant(inside(work))),
    findPublicPlace: (code) => alone(() => db.findPublicPlace(code)),
    close: () => db.close(),
  };
}
