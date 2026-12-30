import { createHash } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import type { PrintingCalls } from '@flicker/schemas';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { DEFAULT_TARGET_MINUTES } from './input';

/** Who changes something, when, and under which id. Everything is done through its `tx`. */
export interface Work {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly now: Date;
  /** The request's record id, the call's `changeId` or the event's id. */
  readonly changeId: string;
  readonly staffId: string | null;
  /** The Printing dock, asked for whoever makes this change. It may be off or not there. */
  readonly printing: Pick<PrintingCalls, 'print' | 'readKitchenPrinting'>;
}

export type Refusal = { readonly reason: string } & Readonly<Record<string, unknown>>;
/** Why a change was not saved. Nothing of it was: throwing undoes the transaction. */
export class Refused extends Error {
  constructor(readonly refusal: Refusal) {
    super('The change was refused');
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

/**
 * Changes to one restaurant's kitchen take turns, so every check still holds when it is saved, and
 * an order that comes by event and by call at the same moment is made once. Look up what other docks
 * know before taking this, never while waiting for them to change something.
 */
export async function lockKitchen(tx: Tx, { tenantId }: TenantSession): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kitchen:${tenantId}`}, 0))`,
  );
}

/** Runs a change once. The same change sent again does nothing and gets the first answer. */
export async function changeOnce<T extends object>(
  { tx, session, changeId }: Pick<Work, 'tx' | 'session' | 'changeId'>,
  action: string,
  /** Everything asked for. The same id with something else is a mistake, not a retry. */
  request: unknown,
  change: () => Promise<T>,
): Promise<{ answer: T; repeat: boolean }> {
  const { tenantId } = session;
  await lockKitchen(tx, session);
  const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
  const [earlier] = await tx
    .select()
    .from(t.changes)
    .where(and(eq(t.changes.tenantId, tenantId), eq(t.changes.id, changeId)));
  if (earlier !== undefined) {
    if (earlier.action !== action || earlier.requestHash !== requestHash) refuse('id_used');
    return { answer: earlier.answer as T, repeat: true };
  }
  const answer = await change();
  await tx.insert(t.changes).values({ tenantId, id: changeId, action, requestHash, answer });
  return { answer, repeat: false };
}

/**
 * The same for a change that a device saved without internet. It may have reached the route under this
 * id already, and only the answer was lost: then it is done. The route names things its own way, so
 * only the action is compared.
 */
export async function changeFromDevice<T>(
  { tx, session, changeId }: Pick<Work, 'tx' | 'session' | 'changeId'>,
  action: string,
  body: object,
  change: () => Promise<T>,
): Promise<T | undefined> {
  const { tenantId } = session;
  await lockKitchen(tx, session);
  const [earlier] = await tx
    .select({ action: t.changes.action })
    .from(t.changes)
    .where(and(eq(t.changes.tenantId, tenantId), eq(t.changes.id, changeId)));
  if (earlier !== undefined) {
    if (earlier.action !== action) refuse('id_used');
    return undefined;
  }
  const result = await change();
  const requestHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  await tx
    .insert(t.changes)
    .values({ tenantId, id: changeId, action, requestHash, answer: { offline: true } });
  return result;
}

export interface Station {
  readonly id: string;
  readonly name: string;
  readonly targetMinutes: number;
  readonly screen: boolean;
  readonly slip: boolean;
  readonly spoken: boolean;
  /** Takes whatever no other station does. It can be renamed, never removed. */
  readonly main: boolean;
}

const newMain = {
  name: 'Kitchen',
  targetMinutes: DEFAULT_TARGET_MINUTES,
  screen: true,
  slip: false,
  spoken: false,
};

/** The stations in use, in order. The main one is there from the start. */
export async function loadStations(tx: Tx, { tenantId }: TenantSession): Promise<Station[]> {
  const rows = await tx
    .select({
      id: t.stations.id,
      name: t.stations.name,
      targetMinutes: t.stations.targetMinutes,
      screen: t.stations.screen,
      slip: t.stations.slip,
      spoken: t.stations.spoken,
    })
    .from(t.stations)
    .where(and(eq(t.stations.tenantId, tenantId), isNull(t.stations.archivedAt)))
    .orderBy(asc(t.stations.position), asc(t.stations.createdAt), asc(t.stations.id));
  const found = rows.map((s) => ({ ...s, main: s.id === tenantId }));
  return found.some((s) => s.main) ? found : [{ id: tenantId, ...newMain, main: true }, ...found];
}

/** Saves the main station the first time something needs it. */
export async function saveMainStation(tx: Tx, { tenantId }: TenantSession): Promise<void> {
  await tx
    .insert(t.stations)
    .values({ tenantId, id: tenantId, ...newMain })
    .onConflictDoNothing({ target: [t.stations.tenantId, t.stations.id] });
}
