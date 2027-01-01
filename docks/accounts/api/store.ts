import { data, type TenantSession, type Tx } from '@flicker/db';
import type { BillingCalls, PaymentsCalls, ShiftsCalls, StockCalls } from '@flicker/schemas';
import type { recordActivity } from '@flicker/station/activity';
import type { ApprovalAction } from '@flicker/station/staff';
import { and, eq, inArray, sql } from 'drizzle-orm';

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
/** With the docks that know the rest. Each may be missing. */
export interface Sources extends Place {
  readonly billing: BillingCalls;
  readonly payments: PaymentsCalls;
  readonly shifts: ShiftsCalls;
  readonly stock: StockCalls;
}
/** Who does something, when and with which id. Everything goes through its `tx`. */
export interface Act extends Sources {
  readonly changeId: string;
  readonly at: Date;
  /** Null for an owner signed in by email, and for what follows from a change of a bill. */
  readonly staffId: string | null;
  /** Gives who allowed it, or refuses. */
  readonly approve: (about: {
    readonly action: ApprovalAction;
    readonly recordId: string;
    readonly amountPaise: number;
    readonly approvalId: string | null;
  }) => Promise<string | null>;
  readonly log: (
    activity: Omit<Parameters<typeof recordActivity>[2], 'approvedBy'>,
    approvedBy?: string | null,
  ) => Promise<void>;
}

/** Changes of a restaurant's customer accounts take turns, so that no limit is passed by two at once. */
export const lockAccounts = ({ tx, session }: Place) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`accounts:${session.tenantId}`}, 0))`,
  );

export interface Span {
  readonly fromDay: string;
  readonly toDay: string;
}
export function spanOf(month: string): Span {
  const [year = 0, number = 0] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return { fromDay: `${month}-01`, toDay: `${month}-${last}` };
}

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
