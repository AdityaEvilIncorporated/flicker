import { data, type TenantSession, type Tx } from '@flicker/db';
import type { recordActivity } from '@flicker/station/activity';
import type { ApprovalAction } from '@flicker/station/staff';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { businessDate } from '@flicker/money';

/** Why nothing was saved. Throwing undoes the transaction. */
export type Refusal = { readonly reason: string } & Readonly<Record<string, unknown>>;
export class Refused extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super('The change was refused');
    this.name = 'Refused';
    this.refusal = refusal;
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

export interface Place {
  readonly tx: Tx;
  readonly session: TenantSession;
}
/** Who does something, when and with which id. Everything goes through its `tx`. */
export interface Act extends Place {
  /** The request's record id, or the id of the record made without internet. */
  readonly changeId: string;
  readonly at: Date;
  /** Null for an owner signed in by email. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
  readonly offline: boolean;
  readonly log: (
    activity: Omit<Parameters<typeof recordActivity>[2], 'approvedBy'> & {
      readonly approvedBy?: string;
    },
  ) => Promise<void>;
}
/** A manager's yes, for who may not do it alone. Gives who approved, or null if nobody had to. */
export type Approve = (about: {
  readonly approvalId: string | null;
  readonly action: ApprovalAction;
  readonly recordId: string;
  readonly amountPaise: number;
}) => Promise<string | null>;

/** Changes in a restaurant's bar take turns, so that two tills cannot bill one tab or number twice. */
export const lockBar = ({ tx, session }: Place) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`bar:${session.tenantId}`}, 0))`);

export type Rules = typeof t.rules.$inferSelect;
export type Drink = typeof t.drinks.$inferSelect;
export type Size = typeof t.sizes.$inferSelect;

/** What the owner typed last, or what counted at that moment. Undefined until there is something. */
export async function rulesAt({ tx, session }: Place, at?: Date): Promise<Rules | undefined> {
  const r = t.rules;
  const mine = eq(r.tenantId, session.tenantId);
  const newest = (where = mine as ReturnType<typeof and>) =>
    tx.select().from(r).where(where).orderBy(desc(r.createdAt)).limit(1);
  const [then] = at === undefined ? [] : await newest(and(mine, lte(r.at, at)));
  return then ?? (await newest())[0];
}

/** The dry days from that day on. */
export const dryDaysFrom = ({ tx, session }: Place, from: Date) => {
  const d = t.dryDays;
  return tx
    .select({ id: d.id, day: d.day, name: d.name })
    .from(d)
    .where(
      and(
        ...[eq(d.tenantId, session.tenantId), isNull(d.removedAt)],
        gte(d.day, businessDate(from)),
      ),
    )
    .orderBy(asc(d.day));
};

/** These drinks, or all that are on the list. */
export const drinksOf = ({ tx, session }: Place, ids?: readonly string[]): Promise<Drink[]> => {
  const d = t.drinks;
  return tx
    .select()
    .from(d)
    .where(
      and(
        eq(d.tenantId, session.tenantId),
        ids === undefined ? isNull(d.archivedAt) : inArray(d.id, [...ids]),
      ),
    )
    .orderBy(asc(sql`lower(${d.name})`), asc(d.id));
};
export const sizesOf = ({ tx, session }: Place): Promise<Size[]> => {
  const s = t.sizes;
  return tx
    .select()
    .from(s)
    .where(and(eq(s.tenantId, session.tenantId), isNull(s.archivedAt)))
    .orderBy(asc(s.position));
};

/** The names of those who did something, also of those who left. */
export async function namesOf(
  { tx, session }: Place,
  ids: readonly (string | null)[],
): Promise<(id: string | null) => string | null> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  const s = data.staff;
  const rows =
    wanted.length === 0
      ? []
      : await tx
          .select({ id: s.id, name: s.name })
          .from(s)
          .where(and(eq(s.tenantId, session.tenantId), inArray(s.id, wanted)));
  const names = new Map(rows.map((one) => [one.id, one.name]));
  return (id) => (id === null ? null : (names.get(id) ?? null));
}
