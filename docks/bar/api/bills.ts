import { randomUUID } from 'node:crypto';
import { toPage, type BusinessDetails, type PageInput } from '@flicker/dock-sdk';
import { businessDate, financialYear } from '@flicker/money';
import { AppError } from '@flicker/station';
import { and, asc, desc, eq, gt, gte, lt, max, sql } from 'drizzle-orm';
import { billOf } from '../calc';
import * as t from '../db/schema';
import type { PayInput } from './input';
import { lockBar, namesOf, refuse, rulesAt, type Act, type Approve, type Place } from './store';
import { endTab, findTab, linesOf, openTab, type Bill } from './tabs';

const [i, p] = [t.bills, t.payments];

// Numbers: a series of their own, which no device of Billing can have

const FIRST_SERIES = 'BAR';
const LONGEST = 16;
const HOUR_MS = 3_600_000;
const CODE_LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * After a restore nobody knows which numbers are on paper, so the hour names a new series. Each outlet
 * after the first has its number in its series, because nobody there sees the numbers of the others.
 */
function codedSeries(outlet: string, at: Date, later: number): string {
  let rest = (Math.floor(at.getTime() / HOUR_MS) + later) % CODE_LETTERS.length ** 3;
  let code = '';
  for (let n = 0; n < 3; n++) {
    code = `${CODE_LETTERS[rest % CODE_LETTERS.length]}${code}`;
    rest = Math.floor(rest / CODE_LETTERS.length);
  }
  return `B${outlet}-${code}`;
}
/** Empty for the first outlet, then 2, 3 and so on. Outlets are never deleted, so it stays the same. */
async function numberOfOutlet({ tx, session }: Act): Promise<string> {
  const { rows } = await tx.execute<{ before: number }>(sql`
    SELECT count(*)::int AS before FROM outlets o
      JOIN outlets here ON here.tenant_id = o.tenant_id AND here.id = app.outlet_id()
     WHERE o.tenant_id = ${session.tenantId} AND (o.created_at, o.id) < (here.created_at, here.id)`);
  const before = rows[0]?.before ?? 0;
  return before === 0 ? '' : String(before + 1);
}
/** `BAR/2627/000001`, or `BAR2/2627/000001` at the second outlet, never longer than 16. */
const digitsOf = (series: string) => Math.min(6, LONGEST - series.length - 6);

async function nextNumber(act: Act) {
  const { tx, session, at } = act;
  const outlet = await numberOfOutlet(act);
  const mine = eq(i.tenantId, session.tenantId);
  const year = financialYear(at);
  const [newest] = await tx
    .select({
      series: i.series,
      isOurs: sql<boolean>`${i.madeIn} = app.this_database()`,
    })
    .from(i)
    .where(mine)
    .orderBy(desc(i.createdAt))
    .limit(1);
  const { rows } = await tx.execute<{ yes: boolean }>(sql`SELECT app.was_restored() AS yes`);
  const mayBeForgotten = newest === undefined ? rows[0]?.yes !== false : !newest.isOurs;
  const lastOf = async (series: string) => {
    const [row] = await tx
      .select({ last: max(i.sequence) })
      .from(i)
      .where(and(mine, eq(i.series, series), eq(i.financialYear, year)));
    return row?.last ?? 0;
  };
  const isUsed = async (series: string) =>
    (await tx.$count(i, and(mine, eq(i.series, series)))) > 0;

  let series = mayBeForgotten ? undefined : (newest?.series ?? `${FIRST_SERIES}${outlet}`);
  let last = series === undefined ? 0 : await lastOf(series);
  if (series !== undefined && last >= 10 ** digitsOf(series) - 1) series = undefined;
  if (series === undefined) {
    last = 0;
    series = codedSeries(outlet, at, 0);
    for (let n = 1; await isUsed(series); n++) series = codedSeries(outlet, at, n);
  }
  const sequence = last + 1;
  const count = String(sequence).padStart(digitsOf(series), '0');
  return { series, financialYear: year, sequence, number: `${series}/${year}/${count}` };
}

async function findBill({ tx, session }: Place, id: string): Promise<Bill | undefined> {
  const [bill] = await tx
    .select()
    .from(i)
    .where(and(eq(i.tenantId, session.tenantId), eq(i.id, id)));
  return bill;
}
const paymentsOf = ({ tx, session }: Place, billId: string) =>
  tx
    .select()
    .from(p)
    .where(and(eq(p.tenantId, session.tenantId), eq(p.billId, billId)))
    .orderBy(asc(p.at), asc(p.method));

/** Makes the bill of a tab. Nothing more can be poured onto it, unless the bill becomes void. */
export async function makeBill(
  act: Act,
  business: BusinessDetails | null,
  tabId: string,
  shownPaise: number,
) {
  await lockBar(act);
  const { tx, session, changeId: id, at, staffId, deviceId } = act;
  const before = await findBill(act, id);
  if (before !== undefined) return before.tabId === tabId ? { billId: id } : refuse('id_used');
  await openTab(act, tabId);
  if (business === null) return refuse('legal_details_needed');
  const lines = (await linesOf(act, [tabId])).filter((one) => one.removedAt === null);
  if (lines.length === 0) refuse('tab_empty');
  const sums = billOf(lines);
  if (sums.totalPaise !== shownPaise) refuse('total_changed', { totalPaise: sums.totalPaise });
  const { name, legalName, address } = business;
  await tx.insert(i).values({
    ...{ tenantId: session.tenantId, id, tabId, ...(await nextNumber(act)), ...sums },
    seller: { name, legalName, address, licence: (await rulesAt(act))?.licence ?? null },
    ...{ byStaffId: staffId, deviceId, issuedAt: at },
  });
  await act.log({ action: 'bar.bill_made', recordId: id, amountPaise: sums.totalPaise });
  return { billId: id };
}

/** Takes the money for a bill, all of it at once, and ends the tab. */
export async function payBill(act: Act, id: string, { parts }: PayInput) {
  await lockBar(act);
  const { tx, session, changeId, at, staffId, deviceId } = act;
  const bill = await findBill(act, id);
  if (bill === undefined) return refuse('not_found');
  if (bill.paidAt !== null) {
    const was = (await paymentsOf(act, id)).filter((one) => one.kind === 'taken');
    const isSame =
      was.length === parts.length &&
      parts.every((part) =>
        was.some(
          (one) =>
            one.changeId === changeId &&
            one.method === part.method &&
            one.amountPaise === part.amountPaise,
        ),
      );
    return isSame && bill.voidedAt === null ? { billId: id } : refuse('already_paid');
  }
  if (bill.voidedAt !== null) refuse('is_void');
  if (parts.reduce((sum, one) => sum + one.amountPaise, 0) !== bill.totalPaise) {
    refuse('wrong_sum', { totalPaise: bill.totalPaise });
  }
  if (parts.length > 0) {
    await tx.insert(p).values(
      parts.map((part) => ({
        ...{ tenantId: session.tenantId, id: randomUUID(), billId: id, changeId },
        ...{ ...part, kind: 'taken' as const, byStaffId: staffId, deviceId, at },
      })),
    );
  }
  await tx
    .update(i)
    .set({ paidAt: at })
    .where(and(eq(i.tenantId, session.tenantId), eq(i.id, id)));
  await endTab(act, bill.tabId);
  await act.log({ action: 'bar.bill_paid', recordId: id, amountPaise: bill.totalPaise });
  return { billId: id };
}

/**
 * Makes a bill void and opens its tab again, so that it can be put right. If it was paid, the money
 * is given back the way it came.
 */
export async function voidBill(
  act: Act,
  approve: Approve,
  id: string,
  { reason, approvalId }: { reason: string; approvalId: string | null },
) {
  await lockBar(act);
  const { tx, session, changeId, at, staffId, deviceId } = act;
  const bill = await findBill(act, id);
  if (bill === undefined) return refuse('not_found');
  // Whoever asks again after an answer got lost has what they wanted.
  if (bill.voidedAt !== null) return { tabId: bill.tabId };
  // The tax of a month that is over may have been paid already.
  const monthOf = (day: Date) => businessDate(day).slice(0, 7);
  if (monthOf(bill.issuedAt) !== monthOf(at)) refuse('month_over');
  const about = { action: 'bills.void', recordId: id, amountPaise: bill.totalPaise } as const;
  const approvedBy = await approve({ approvalId, ...about });
  const taken = await paymentsOf(act, id);
  if (taken.length > 0) {
    await tx.insert(p).values(
      taken.map(({ method, amountPaise }) => ({
        ...{ tenantId: session.tenantId, id: randomUUID(), billId: id, changeId, method },
        ...{ amountPaise, kind: 'given_back' as const, byStaffId: staffId, deviceId, at },
      })),
    );
  }
  await tx
    .update(i)
    .set({ voidedAt: at, voidedBy: staffId, voidReason: reason, voidApprovedBy: approvedBy })
    .where(and(eq(i.tenantId, session.tenantId), eq(i.id, id)));
  const b = t.tabs;
  const tab = await findTab(act, bill.tabId);
  if (tab !== undefined && tab.closedAt !== null) {
    await tx
      .update(b)
      // The guest's name went with the payment.
      .set({ closedAt: null, label: tab.tableName === null ? `Bill ${bill.number}` : null })
      .where(and(eq(b.tenantId, session.tenantId), eq(b.id, tab.id)));
  }
  await act.log({
    ...{ action: 'bar.bill_void', recordId: id, amountPaise: bill.totalPaise },
    ...(approvedBy === null ? {} : { approvedBy }),
  });
  return { tabId: bill.tabId };
}

const stateOf = (bill: Bill) =>
  bill.voidedAt !== null ? 'void' : bill.paidAt !== null ? 'paid' : 'to_pay';

export async function listBills(place: Place, { after, limit }: PageInput) {
  const { tx, session } = place;
  const mine = eq(i.tenantId, session.tenantId);
  let older;
  if (after !== undefined) {
    const [last] = await tx
      .select({ at: sql<string>`${i.issuedAt}::text` })
      .from(i)
      .where(and(mine, eq(i.id, after)));
    if (last === undefined) throw new AppError('NOT_FOUND');
    older = sql`(${i.issuedAt}, ${i.id}) < (${last.at}::timestamptz, ${after}::uuid)`;
  }
  const found = await tx
    .select({ bill: i, tableName: t.tabs.tableName })
    .from(i)
    .innerJoin(t.tabs, and(eq(t.tabs.tenantId, i.tenantId), eq(t.tabs.id, i.tabId)))
    .where(and(mine, older))
    .orderBy(desc(i.issuedAt), desc(i.id))
    .limit(limit + 1);
  const { rows, next } = toPage(
    found.map((one) => ({ ...one, id: one.bill.id })),
    limit,
  );
  return {
    bills: rows.map(({ bill, tableName }) => ({
      ...{ id: bill.id, number: bill.number, totalPaise: bill.totalPaise, tableName },
      ...{ state: stateOf(bill), issuedAt: bill.issuedAt.toISOString() },
    })),
    ...{ total: await tx.$count(i, mine), next },
  };
}

export async function readBill(place: Place, id: string) {
  const bill = await findBill(place, id);
  if (bill === undefined) throw new AppError('NOT_FOUND');
  const payments = await paymentsOf(place, id);
  const tab = await findTab(place, bill.tabId);
  const nameOf = await namesOf(place, [bill.byStaffId, bill.voidedBy]);
  return {
    ...{ id, tabId: bill.tabId, number: bill.number, state: stateOf(bill) },
    ...{ tableName: tab?.tableName ?? null, seller: bill.seller, lines: bill.lines },
    ...{ taxes: bill.taxes, subtotalPaise: bill.subtotalPaise, taxablePaise: bill.taxablePaise },
    ...{ taxPaise: bill.taxPaise, roundOffPaise: bill.roundOffPaise, totalPaise: bill.totalPaise },
    ...{ issuedAt: bill.issuedAt.toISOString(), by: nameOf(bill.byStaffId) },
    paid: payments
      .filter((one) => one.kind === 'taken')
      .map(({ method, amountPaise }) => ({ method, amountPaise })),
    void:
      bill.voidedAt === null
        ? null
        : {
            ...{ at: bill.voidedAt.toISOString(), by: nameOf(bill.voidedBy) },
            ...{ reason: bill.voidReason ?? '' },
          },
  };
}

/** A month for the state's tax: by rate and by way of paying. A void bill counts nowhere. */
export async function readMonth(place: Place, month: string) {
  const { tx, session } = place;
  const from = new Date(`${month}-01T00:00:00+05:30`);
  const [year = 0, number = 0] = month.split('-').map(Number);
  const next = `${number === 12 ? year + 1 : year}-${String((number % 12) + 1).padStart(2, '0')}`;
  const until = new Date(`${next}-01T00:00:00+05:30`);
  const ofMonth = and(
    ...[eq(i.tenantId, session.tenantId), gte(i.issuedAt, from), lt(i.issuedAt, until)],
  );
  const counts = sql`${i.voidedAt} IS NULL`;
  const [sums] = await tx
    .select({
      bills: sql<string>`count(*) FILTER (WHERE ${counts})`,
      voided: sql<string>`count(*) FILTER (WHERE ${i.voidedAt} IS NOT NULL)`,
      totalPaise: sql<string>`coalesce(sum(${i.totalPaise}) FILTER (WHERE ${counts}), 0)`,
      taxPaise: sql<string>`coalesce(sum(${i.taxPaise}) FILTER (WHERE ${counts}), 0)`,
      first: sql<string | null>`min(${i.number})`,
      last: sql<string | null>`max(${i.number})`,
    })
    .from(i)
    .where(ofMonth);
  const taxes = await tx
    .select({
      percent: sql<string>`r.percent`,
      taxablePaise: sql<string>`sum(r."taxablePaise")`,
      taxPaise: sql<string>`sum(r."taxPaise")`,
    })
    .from(i)
    .innerJoin(
      sql`LATERAL jsonb_to_recordset(${i.taxes}) AS r(percent numeric, "taxablePaise" bigint, "taxPaise" bigint)`,
      sql`true`,
    )
    .where(and(ofMonth, counts))
    .groupBy(sql`r.percent`)
    .orderBy(sql`r.percent`);
  const methods = await tx
    .select({ method: p.method, paise: sql<string>`sum(${p.amountPaise})` })
    .from(p)
    .innerJoin(i, and(eq(i.tenantId, p.tenantId), eq(i.id, p.billId)))
    .where(and(ofMonth, counts, eq(p.kind, 'taken')))
    .groupBy(p.method)
    .orderBy(p.method);
  return {
    ...{ bills: Number(sums?.bills ?? 0), voided: Number(sums?.voided ?? 0) },
    ...{ totalPaise: Number(sums?.totalPaise ?? 0), taxPaise: Number(sums?.taxPaise ?? 0) },
    ...{ first: sums?.first ?? null, last: sums?.last ?? null },
    taxes: taxes.map((one) => ({
      ...{ percent: Number(one.percent), taxablePaise: Number(one.taxablePaise) },
      taxPaise: Number(one.taxPaise),
    })),
    methods: methods.map((one) => ({ method: one.method, paise: Number(one.paise) })),
  };
}

// For other docks

export async function listCash(
  { tx, session }: Place,
  { after, limit }: { after: { savedAt: string; moveId: string | null }; limit: number },
) {
  const since = new Date(after.savedAt);
  // Times are given in whole milliseconds, so they are compared like that too.
  const saved = sql`date_trunc('milliseconds', ${p.createdAt})`;
  const rows = await tx
    .select()
    .from(p)
    .where(
      and(
        ...[eq(p.tenantId, session.tenantId), eq(p.method, 'cash')],
        after.moveId === null
          ? gt(saved, since.toISOString())
          : sql`(${saved}, ${p.id}) > (${since.toISOString()}::timestamptz, ${after.moveId}::uuid)`,
      ),
    )
    .orderBy(saved, asc(p.id))
    .limit(limit);
  return rows.map((one) => ({
    ...{ moveId: one.id, staffId: one.byStaffId, deviceId: one.deviceId },
    ...{ kind: one.kind === 'taken' ? ('taken' as const) : ('returned' as const) },
    ...{ amountPaise: one.amountPaise, at: one.at.toISOString() },
    savedAt: one.createdAt.toISOString(),
  }));
}

export async function sumDays(
  { tx, session }: Place,
  { fromDay, toDay }: { fromDay: string; toDay: string },
) {
  const day = sql<string>`(${p.at} AT TIME ZONE 'Asia/Kolkata')::date::text`;
  const of = (kind: string) =>
    sql<string>`coalesce(sum(${p.amountPaise}) FILTER (WHERE ${p.kind} = ${kind}), 0)`;
  const rows = await tx
    .select({ day, method: p.method, taken: of('taken'), returned: of('given_back') })
    .from(p)
    .where(
      and(
        ...[eq(p.tenantId, session.tenantId), gte(p.at, new Date(`${fromDay}T00:00:00+05:30`))],
        lt(p.at, new Date(Date.parse(`${toDay}T00:00:00+05:30`) + 86_400_000)),
      ),
    )
    .groupBy(sql`1`, p.method)
    .orderBy(sql`1`, p.method);
  return rows.map(({ taken, returned, ...one }) => ({
    ...{ ...one, takenPaise: Number(taken), returnedPaise: Number(returned) },
  }));
}
