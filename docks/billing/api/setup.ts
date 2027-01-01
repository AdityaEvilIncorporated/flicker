import { data, type TenantSession, type Tx } from '@flicker/db';
import type { BusinessDetails } from '@flicker/dock-sdk';
import { financialYear, type TaxRegime } from '@flicker/money';
import { and, desc, eq, lte, max, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { lastSequence } from '../calc';
import * as t from '../db/schema';
import type { BillNumber, Business, TaxRules } from '../offline-bodies';
import { lock, refuse, type Act } from './store';

type Where = Pick<Act, 'tx' | 'session'>;

// The restaurant's details

const toBusiness = (row: typeof t.businesses.$inferSelect): Business => ({
  id: row.id,
  name: row.name,
  legalName: row.legalName,
  address: row.address,
  gstin: row.gstin,
  fssai: row.fssai,
});

const sameBusiness = (a: BusinessDetails, b: BusinessDetails) =>
  a.name === b.name &&
  a.legalName === b.legalName &&
  a.address === b.address &&
  a.gstin === b.gstin &&
  a.fssai === b.fssai;

export async function newestBusiness({ tx, session }: Where): Promise<Business | undefined> {
  const [row] = await tx
    .select()
    .from(t.businesses)
    .where(and(eq(t.businesses.tenantId, session.tenantId), eq(t.businesses.fromDevice, false)))
    .orderBy(desc(t.businesses.createdAt), desc(t.businesses.id))
    .limit(1);
  return row === undefined ? undefined : toBusiness(row);
}

/** This dock's copy of the details as they are now. A new one is made only when they changed. */
export async function copyBusiness(act: Where, now: BusinessDetails): Promise<Business> {
  const known = await newestBusiness(act);
  if (known !== undefined && sameBusiness(known, now)) return known;
  await lock(act, 'setup');
  const meanwhile = await newestBusiness(act);
  if (meanwhile !== undefined && sameBusiness(meanwhile, now)) return meanwhile;
  const { name, legalName, address, gstin, fssai } = now;
  const copy = { id: randomUUID(), name, legalName, address, gstin, fssai };
  await act.tx.insert(t.businesses).values({ tenantId: act.session.tenantId, ...copy });
  return copy;
}

/** What a device has printed, against the server's copy. After a restore that copy may be gone. */
export async function checkBusiness(
  { tx, session }: Where,
  given: Business,
): Promise<'same' | 'different' | 'unknown'> {
  const [row] = await tx
    .select()
    .from(t.businesses)
    .where(and(eq(t.businesses.tenantId, session.tenantId), eq(t.businesses.id, given.id)));
  if (row === undefined) return 'unknown';
  return sameBusiness(toBusiness(row), given) ? 'same' : 'different';
}

export async function keepBusiness({ tx, session }: Where, given: Business): Promise<void> {
  await tx.insert(t.businesses).values({ tenantId: session.tenantId, ...given, fromDevice: true });
}

// Tax rules

export function toRules(row: typeof t.taxRules.$inferSelect): TaxRules {
  const { serviceChargePercent: percent, serviceChargeTaxClass: taxClass } = row;
  return {
    id: row.id,
    regime: row.regime,
    typedTaxClass: row.typedTaxClass,
    roundToRupee: row.roundToRupee,
    discountLimitPercent: row.discountLimitPercent,
    serviceCharge: percent === null || taxClass === null ? null : { percent, taxClass },
    serviceCode: row.serviceCode,
  };
}

/** `at` gives those that counted then. */
export async function newestRules(
  tx: Tx,
  { tenantId }: TenantSession,
  at?: Date,
): Promise<TaxRules | undefined> {
  const [row] = await tx
    .select()
    .from(t.taxRules)
    .where(
      and(
        eq(t.taxRules.tenantId, tenantId),
        eq(t.taxRules.fromDevice, false),
        at === undefined ? undefined : lte(t.taxRules.createdAt, at),
      ),
    )
    .orderBy(desc(t.taxRules.createdAt), desc(t.taxRules.id))
    .limit(1);
  return row === undefined ? undefined : toRules(row);
}

export async function findRules(
  tx: Tx,
  { tenantId }: TenantSession,
  id: string,
): Promise<TaxRules | undefined> {
  const [row] = await tx
    .select()
    .from(t.taxRules)
    .where(and(eq(t.taxRules.tenantId, tenantId), eq(t.taxRules.id, id)));
  return row === undefined ? undefined : toRules(row);
}

export const sameRules = (a: TaxRules, b: TaxRules): boolean =>
  a.regime === b.regime &&
  a.typedTaxClass === b.typedTaxClass &&
  a.roundToRupee === b.roundToRupee &&
  a.discountLimitPercent === b.discountLimitPercent &&
  a.serviceCode === b.serviceCode &&
  a.serviceCharge?.percent === b.serviceCharge?.percent &&
  a.serviceCharge?.taxClass === b.serviceCharge?.taxClass;

export async function saveRules(
  { tx, session, staffId }: Pick<Act, 'tx' | 'session' | 'staffId'>,
  rules: TaxRules,
  { fromDevice = false } = {},
): Promise<void> {
  const { serviceCharge, ...rest } = rules;
  await tx.insert(t.taxRules).values({
    tenantId: session.tenantId,
    ...rest,
    serviceChargePercent: serviceCharge?.percent ?? null,
    serviceChargeTaxClass: serviceCharge?.taxClass ?? null,
    fromDevice,
    staffId,
  });
}

/** Whoever has a GSTIN is registered, and nobody else may put GST or "composition" on a bill. */
export const taxTypeFits = (regime: TaxRegime, gstin: string | null): boolean =>
  (regime === 'unregistered') === (gstin === null);

// Numbers

/** Without the letters that look like others. */
const CODE_LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODES = CODE_LETTERS.length ** 3;
const HOUR_MS = 60 * 60_000;

/**
 * Three characters that say in which hour a series began. They come round again after more than
 * three years, and a number only has to be new in its own financial year.
 */
export function codeFor(at: Date, later: number): string {
  let rest = (Math.floor(at.getTime() / HOUR_MS) + later) % CODES;
  let code = '';
  for (let i = 0; i < 3; i++) {
    code = `${CODE_LETTERS[rest % CODE_LETTERS.length]}${code}`;
    rest = Math.floor(rest / CODE_LETTERS.length);
  }
  return code;
}

/** The letters of a series, without its code. */
const lettersOf = (series: string) => (series.length > 3 ? series.slice(0, -3) : series);

/** Whether the server may have forgotten something that devices still know. */
export async function wasRestored({ tx }: Pick<Act, 'tx'>): Promise<boolean> {
  const { rows } = await tx.execute<{ yes: boolean }>(sql`SELECT app.was_restored() AS yes`);
  return rows[0]?.yes !== false;
}

async function seriesRow({ tx, session }: Where, series: string) {
  const [row] = await tx
    .select()
    .from(t.series)
    .where(and(eq(t.series.tenantId, session.tenantId), eq(t.series.series, series)));
  return row;
}

/** Null when no such device is known. */
export async function deviceLetters(
  { tx, session }: Where,
  deviceId: string,
): Promise<string | null> {
  const d = data.devices;
  const [device] = await tx
    .select({ letters: d.billSeries })
    .from(d)
    .where(and(eq(d.tenantId, session.tenantId), eq(d.id, deviceId)));
  return device?.letters ?? null;
}

/**
 * Whether this device numbers its bills with this series. The server may have forgotten one after a
 * restore. The letters are still the device's own, so it is written down again.
 */
export async function ownsSeries(act: Where, deviceId: string, series: string): Promise<boolean> {
  const row = await seriesRow(act, series);
  if (row !== undefined) return row.deviceId === deviceId;
  if ((await deviceLetters(act, deviceId)) !== lettersOf(series)) return false;
  await lock(act, 'setup');
  const { tenantId } = act.session;
  await act.tx
    .insert(t.series)
    .values({ tenantId, id: randomUUID(), deviceId, series })
    .onConflictDoNothing();
  return (await seriesRow(act, series))?.deviceId === deviceId;
}

/** For a bill with another device's letters that a manager accepted. Nobody gets them from now on. */
export async function keepSeries(act: Where, deviceId: string, series: string): Promise<void> {
  await act.tx
    .insert(t.series)
    .values({ tenantId: act.session.tenantId, id: randomUUID(), deviceId, series })
    .onConflictDoNothing();
}

/** The highest number the server has of a series. */
async function lastSaved({ tx, session }: Where, series: string, year: string): Promise<number> {
  const [row] = await tx
    .select({ last: max(t.bills.sequence) })
    .from(t.bills)
    .where(
      and(
        eq(t.bills.tenantId, session.tenantId),
        eq(t.bills.series, series),
        eq(t.bills.financialYear, year),
      ),
    );
  return row?.last ?? 0;
}

/**
 * Which series a device numbers its bills with, and the last number used. From here it counts on by
 * itself, also with internet: only it knows the bills it has not sent yet.
 *
 * `known` is what it remembers. A device that remembers nothing may have given out numbers that
 * never arrived, so it never goes on with an old series.
 */
export async function numbersFor(
  act: Act & { readonly deviceId: string },
  known: { readonly series: string; readonly financialYear: string; readonly last: number } | null,
): Promise<{ series: string; financialYear: string; last: number }> {
  const { tx, session, deviceId, at } = act;
  const year = financialYear(at);
  await lock(act, `device:${deviceId}`);
  // A clock that ran ahead: how far it counted this year is forgotten, and may be on paper.
  const isLater = known !== null && known.financialYear > year;
  if (known !== null && !isLater && (await ownsSeries(act, deviceId, known.series))) {
    const saved = await lastSaved(act, known.series, year);
    const last = Math.max(saved, known.financialYear === year ? known.last : 0);
    if (last < lastSequence(known.series)) {
      return { series: known.series, financialYear: year, last };
    }
  }

  const mine = and(eq(t.series.tenantId, session.tenantId), eq(t.series.deviceId, deviceId));
  const earlier = await tx.select().from(t.series).where(mine);
  // The same request again: its first answer got lost.
  const repeat = earlier.find((s) => s.id === act.changeId);
  if (repeat !== undefined) {
    const last = await lastSaved(act, repeat.series, year);
    return { series: repeat.series, financialYear: year, last };
  }
  const letters = await deviceLetters(act, deviceId);
  if (letters === null) throw new Error('Numbers for a device that is not there');
  await lock(act, 'setup');
  // After a restore even the letters may have been another device's, one that the server forgot.
  const isFirst = earlier.length === 0 && known === null && !(await wasRestored(act));
  let series = isFirst ? letters : `${letters}${codeFor(at, 0)}`;
  for (let n = 1; (await seriesRow(act, series)) !== undefined; n++) {
    series = `${letters}${codeFor(at, n)}`;
  }
  await tx
    .insert(t.series)
    .values({ tenantId: session.tenantId, id: act.changeId, deviceId, series });
  return { series, financialYear: year, last: 0 };
}

/** Checks the number a device gave a new bill. Others wait until this bill is saved. */
export async function claimNumber(
  act: Act & { readonly deviceId: string },
  { series, financialYear: year, sequence }: BillNumber,
): Promise<void> {
  const now = financialYear(act.at);
  if (year !== now) refuse('wrong_year', { financialYear: now });
  if (!(await ownsSeries(act, act.deviceId, series))) refuse('wrong_series');
  if (sequence > lastSequence(series)) refuse('no_numbers_left');
  await lock(act, `series:${series}`);
  const last = await lastSaved(act, series, year);
  if (sequence <= last) refuse('number_taken', { last });
}

/** For a bill made without internet, which may arrive after later ones. */
export async function isNumberTaken(act: Where, number: BillNumber): Promise<boolean> {
  await lock(act, `series:${number.series}`);
  const found = await act.tx
    .select({ id: t.bills.id })
    .from(t.bills)
    .where(
      and(
        eq(t.bills.tenantId, act.session.tenantId),
        eq(t.bills.series, number.series),
        eq(t.bills.financialYear, number.financialYear),
        eq(t.bills.sequence, number.sequence),
      ),
    );
  return found.length > 0;
}
