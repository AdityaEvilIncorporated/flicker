import { data, type TenantSession, type Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { billSeries } from '@flicker/station/devices';
import { and, desc, eq, isNotNull, isNull, max, ne, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { MAX_NUMBER } from '../offline-bodies';
import type { TokenNumber } from './rules';
import { refuse } from './store';

/** The first choice for orders that no device numbers. It is a letter like any other. */
const SERVER_LETTER = 'W';
/** A token made just before midnight may arrive just after it, and clocks differ a little. */
const DAY_SLACK_MS = 10 * 60_000;

const lock = (tx: Tx, { tenantId }: TenantSession, what: string) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`orders:${tenantId}:${what}`}, 0))`,
  );

/** Without a device, each outlet has a letter of its own. */
const usedBy = (deviceId: string | null) =>
  deviceId === null
    ? and(
        isNull(t.letters.deviceId),
        sql`${t.letters.outletId} IS NOT DISTINCT FROM app.own_outlet()`,
      )
    : eq(t.letters.deviceId, deviceId);

/** The letter a device's tokens begin with. It gets one the first time, and keeps it. */
export async function letterOf(
  tx: Tx,
  session: TenantSession,
  deviceId: string | null,
): Promise<string> {
  const { tenantId } = session;
  const current = async () => {
    const [row] = await tx
      .select({ letter: t.letters.letter })
      .from(t.letters)
      .where(and(eq(t.letters.tenantId, tenantId), usedBy(deviceId)))
      .orderBy(desc(t.letters.chosenAt), desc(t.letters.id))
      .limit(1);
    return row?.letter;
  };
  const known = await current();
  if (known !== undefined) return known;

  await lock(tx, session, 'letters');
  const meanwhile = await current();
  if (meanwhile !== undefined) return meanwhile;
  const devices = await tx
    .select({ id: data.devices.id, series: data.devices.billSeries })
    .from(data.devices)
    .where(eq(data.devices.tenantId, tenantId));
  const taken = new Set(
    (
      await tx
        .select({ letter: t.letters.letter })
        .from(t.letters)
        .where(eq(t.letters.tenantId, tenantId))
    ).map((l) => l.letter),
  );
  let letter = deviceId === null ? SERVER_LETTER : devices.find((d) => d.id === deviceId)?.series;
  if (letter === undefined || taken.has(letter)) {
    // Leaves alone what other devices would get by themselves.
    for (const d of devices) taken.add(d.series);
    for (let n = 0; letter === undefined || taken.has(letter); n++) letter = billSeries(n);
  }
  await tx.insert(t.letters).values({
    ...{ tenantId, deviceId, letter },
    ...(deviceId === null ? { outletId: sql`app.own_outlet()` } : {}),
  });
  return letter;
}

/** Another letter for this device. One that any other device has or had is refused. */
export async function chooseLetter(
  tx: Tx,
  session: TenantSession,
  deviceId: string,
  letter: string,
): Promise<void> {
  const { tenantId } = session;
  await lock(tx, session, 'letters');
  const [row] = await tx
    .select()
    .from(t.letters)
    .where(and(eq(t.letters.tenantId, tenantId), eq(t.letters.letter, letter)));
  if (row !== undefined) {
    if (row.deviceId !== deviceId) refuse('letter_taken');
    await tx
      .update(t.letters)
      .set({ chosenAt: sql`clock_timestamp()` })
      .where(and(eq(t.letters.tenantId, tenantId), eq(t.letters.id, row.id)));
    return;
  }
  const [device] = await tx
    .select({ id: data.devices.id })
    .from(data.devices)
    .where(
      and(
        eq(data.devices.tenantId, tenantId),
        eq(data.devices.billSeries, letter),
        ne(data.devices.id, deviceId),
      ),
    );
  if (device !== undefined) refuse('letter_taken');
  await tx.insert(t.letters).values({ tenantId, deviceId, letter });
}

/** The first number not given out yet, as far as the server knows. */
export async function nextNumber(
  tx: Tx,
  { tenantId }: TenantSession,
  day: string,
  letter: string,
): Promise<number> {
  const [row] = await tx
    .select({ last: max(t.orders.number) })
    .from(t.orders)
    .where(
      and(
        eq(t.orders.tenantId, tenantId),
        eq(t.orders.numberDay, day),
        eq(t.orders.numberLetter, letter),
      ),
    );
  return (row?.last ?? 0) + 1;
}

/**
 * Checks the number that a device gave out, or gives one when no device does. Others who want a
 * number with this letter wait until the transaction ends, so two orders never get the same.
 */
export async function claimNumber(
  tx: Tx,
  session: TenantSession,
  wanted: TokenNumber | null,
  { deviceId, at }: { readonly deviceId: string | null; readonly at: Date },
): Promise<TokenNumber> {
  if (wanted === null) {
    // A device may have given out numbers that have not arrived yet, so only it can say the next.
    if (deviceId !== null) refuse('token_needed');
    const letter = await letterOf(tx, session, null);
    await lock(tx, session, `numbers:${letter}`);
    const day = businessDate(at);
    const number = await nextNumber(tx, session, day, letter);
    if (number > MAX_NUMBER) refuse('no_numbers_left');
    return { day, letter, number };
  }
  const days = [-DAY_SLACK_MS, DAY_SLACK_MS].map((d) => businessDate(new Date(at.getTime() + d)));
  if (!days.includes(wanted.day)) refuse('wrong_day', { day: businessDate(at) });
  if (!(await isLetterOf(tx, session, deviceId, wanted.letter))) refuse('wrong_letter');
  await lock(tx, session, `numbers:${wanted.letter}`);
  if (await isGivenOut(tx, session, wanted)) {
    refuse('token_taken', { next: await nextNumber(tx, session, wanted.day, wanted.letter) });
  }
  return wanted;
}

/**
 * For an order made without internet: the customer already holds this token, so it is kept as it is.
 * `doubtful` means that it cannot be told apart from another one, and staff should look.
 *
 * The letter may be another device's: that device passed the order on, and its own copy may arrive
 * later or at the same moment. Whichever comes first must be saved alike. If the number is ever
 * given to a second order, that one is doubtful.
 */
export async function keepNumber(
  tx: Tx,
  session: TenantSession,
  given: TokenNumber,
): Promise<{ doubtful: boolean }> {
  await lock(tx, session, `numbers:${given.letter}`);
  return {
    doubtful:
      !(await isLetterOfAnyDevice(tx, session, given.letter)) ||
      (await isGivenOut(tx, session, given)),
  };
}

async function isLetterOf(
  tx: Tx,
  { tenantId }: TenantSession,
  deviceId: string | null,
  letter: string,
): Promise<boolean> {
  if (deviceId === null) return false;
  const found = await tx
    .select({ id: t.letters.id })
    .from(t.letters)
    .where(
      and(
        eq(t.letters.tenantId, tenantId),
        eq(t.letters.letter, letter),
        eq(t.letters.deviceId, deviceId),
      ),
    );
  return found.length > 0;
}

async function isLetterOfAnyDevice(
  tx: Tx,
  { tenantId }: TenantSession,
  letter: string,
): Promise<boolean> {
  const found = await tx
    .select({ id: t.letters.id })
    .from(t.letters)
    .where(
      and(
        eq(t.letters.tenantId, tenantId),
        eq(t.letters.letter, letter),
        isNotNull(t.letters.deviceId),
      ),
    );
  return found.length > 0;
}

async function isGivenOut(
  tx: Tx,
  { tenantId }: TenantSession,
  { day, letter, number }: TokenNumber,
): Promise<boolean> {
  const found = await tx
    .select({ id: t.orders.id })
    .from(t.orders)
    .where(
      and(
        eq(t.orders.tenantId, tenantId),
        eq(t.orders.numberDay, day),
        eq(t.orders.numberLetter, letter),
        eq(t.orders.number, number),
      ),
    )
    .limit(1);
  return found.length > 0;
}
