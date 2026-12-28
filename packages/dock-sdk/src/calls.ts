import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { data, type Database, type TenantSession, type Tx } from '@flicker/db';
import type { Callable, CallAnswer, CallInput, DockCall, DockCallSet } from '@flicker/schemas';
import type { CallDock } from '@flicker/station/events';
import type { DinerVisit } from '@flicker/station/public';
import { can, type Permission, type Principal } from '@flicker/station/staff';
import { and, eq } from 'drizzle-orm';
import type { DockDefinition, DockState } from './manifest';

/** On whose behalf a dock asks. The base sets it, so a dock cannot pretend to ask for someone else. */
export type CallerIdentity =
  | { readonly kind: 'staff'; readonly principal: Principal }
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
  /** The transaction to work in. Without it, each call has its own, from `db`. */
  readonly tx?: Tx;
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
  function link(asking: readonly string[], source: CallSource): CallDock {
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
        const state = source.states[dockId] ?? 'unapproved';
        const answerer = offer?.answers[name];
        if (answerer === undefined || state === 'unapproved') return refused('not_available');
        if (state !== 'on' && call.whenOff === 'refuses') return refused('not_available');
        if (!mayAsk(source.caller, call, answerer)) return refused('not_allowed');

        const run = async (tx: Tx): Promise<unknown> => {
          const context: AnswerContext = {
            tx,
            session: source.session,
            caller: source.caller,
            callDock: link([...asking, dockId], { ...source, tx }),
          };
          const answer = await answerer.answer(context, input);
          return fits(call.answer, answer, `${label} and got an answer not in the contract`);
        };
        return inOwnPart(source, call.changes, (tx) =>
          call.changes ? once(tx, source.session, { dockId, name, input }, () => run(tx)) : run(tx),
        );
      };
      return Object.fromEntries(
        Object.entries(contract).map(([name, call]) => [name, ask(name, call)]),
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

function mayAsk(caller: CallerIdentity, call: DockCall, answerer: CallAnswerer<DockCall>): boolean {
  if (!call.callers.includes(caller.kind)) return false;
  if (caller.kind !== 'staff') return true;
  const { staff } = answerer;
  return staff === 'any_role' || (staff !== undefined && can(caller.principal.role, staff));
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

/**
 * Makes a change once for each `changeId`, however often it is asked for. The row is written first,
 * so a repeat sent at the same moment waits here until the first is saved or undone.
 */
async function once(
  tx: Tx,
  session: TenantSession,
  asked: { readonly dockId: string; readonly name: string; readonly input: unknown },
  run: () => Promise<unknown>,
): Promise<unknown> {
  const t = data.dockChanges;
  const { dockId, name, input } = asked;
  const { changeId } = input as { changeId: string };
  const request = createHash('sha256')
    .update(`${name} ${JSON.stringify(input)}`)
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
  if ((answer as { ok: boolean }).ok) {
    await tx
      .update(t)
      .set({ answer: answer as Record<string, unknown> })
      .where(and(eq(t.tenantId, session.tenantId), eq(t.id, mine.id)));
  }
  return answer;
}

const openTransaction = new AsyncLocalStorage<{ open: boolean }>();

/**
 * The database as docks get it. A transaction begun inside another would hold a second connection,
 * and a few such requests at once would wait for each other for ever (L-067). So it is refused.
 */
export function oneTransactionAtATime(db: Database): Database {
  const alone =
    <A extends unknown[], T>(begin: (...args: A) => Promise<T>) =>
    async (...args: A): Promise<T> => {
      if (openTransaction.getStore()?.open === true) {
        throw new Error('A transaction is already open here. Work through its tx (L-067)');
      }
      const mark = { open: true };
      try {
        return await openTransaction.run(mark, () => begin(...args));
      } finally {
        mark.open = false;
      }
    };
  return {
    ...db,
    withTenant: (session, work, options) => alone(() => db.withTenant(session, work, options))(),
    withoutTenant: (work) => alone(() => db.withoutTenant(work))(),
  };
}
