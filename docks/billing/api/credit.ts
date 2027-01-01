import {
  businessDate,
  creditAmount,
  creditParts,
  financialYear,
  NOTHING_BACK,
  withTax,
  type CreditAmounts,
} from '@flicker/money';
import { and, desc, eq, isNull, max, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { formatNumber, lastSequence } from '../calc';
import * as t from '../db/schema';
import { codeFor, deviceLetters, wasRestored } from './setup';
import { lock, refuse, type Act, type Bill } from './store';

/**
 * Credit notes: what a restaurant with a GSTIN needs to lower its tax after a tax invoice became
 * less. Each refund, and a service charge taken off, has its own. The bill itself never changes.
 */

/** Restaurants without GST, or in the composition scheme, make no tax invoice and so no note. */
export const needsNote = ({ row }: Bill): boolean => row.regime === 'regular';

/** The bill's lines and then its service charge, by their place on the bill. The charge is 0. */
function partsOf({ row, lines }: Bill) {
  const parts = lines.map((l) => ({
    position: l.position,
    taxable: l.taxablePaise,
    cgst: l.cgstPaise,
    sgst: l.sgstPaise,
    vat: l.vatPaise,
  }));
  if (row.serviceChargePaise !== null) {
    parts.push({
      position: 0,
      taxable: row.serviceChargePaise,
      cgst: row.serviceChargeCgstPaise ?? 0,
      sgst: row.serviceChargeSgstPaise ?? 0,
      vat: 0,
    });
  }
  return parts;
}

interface Credit extends CreditAmounts {
  /** Of the same length as `parts`. */
  readonly positions: readonly number[];
}

/** The bill, and what its notes gave back so far. */
function standing(bill: Bill) {
  const { refunds, chargeOff, credits } = bill;
  const removals = chargeOff !== null && chargeOff.taxablePaise + chargeOff.amountPaise > 0 ? 1 : 0;
  // From before there were credit notes. What they took off which line is not known.
  if (credits.length < refunds.length + removals) refuse('refund_without_note');
  const parts = partsOf(bill);
  const given = {
    parts: parts.map(({ position }) =>
      credits
        .flatMap((c) => c.lines.filter((l) => l.position === position))
        .reduce(
          (sum, l) => ({
            taxable: sum.taxable + l.taxablePaise,
            cgst: sum.cgst + l.cgstPaise,
            sgst: sum.sgst + l.sgstPaise,
            vat: sum.vat + l.vatPaise,
          }),
          NOTHING_BACK,
        ),
    ),
    roundOff: credits.reduce((sum, c) => sum + c.note.roundOffPaise, 0),
  };
  const whole = {
    parts: parts.map(({ taxable, cgst, sgst, vat }) => ({ taxable, cgst, sgst, vat })),
    roundOff: bill.row.roundOffPaise,
  };
  return { whole, given, positions: parts.map((p) => p.position) };
}

/**
 * A refund: from the lines that staff named, or from all of them in proportion. The service charge
 * comes last, so that it can still be taken off after a small refund.
 */
export function creditForRefund(
  bill: Bill,
  amountPaise: number,
  lines: readonly { readonly position: number; readonly amountPaise: number }[] | null,
): Credit {
  const { whole, given, positions } = standing(bill);
  if (lines === null) {
    return { ...creditAmount(whole, given, amountPaise, positions.indexOf(0)), positions };
  }
  const wanted = new Map<number, number>();
  for (const line of lines) {
    const i = positions.indexOf(line.position);
    const [part, before] = [whole.parts[i], given.parts[i]];
    if (part === undefined || before === undefined) refuse('lines_do_not_match');
    const leftPaise = withTax(part) - withTax(before);
    if (line.amountPaise > leftPaise) {
      refuse('more_than_line', { position: line.position, leftPaise });
    }
    wanted.set(i, line.amountPaise);
  }
  return { ...creditParts(whole, given, wanted), positions };
}

/** The whole service charge. `roundOff` is what the bill's rounding changes by. */
export function creditForCharge(bill: Bill, roundOff: number): Credit {
  const { whole, given, positions } = standing(bill);
  const i = positions.indexOf(0);
  if (withTax(given.parts[i] ?? NOTHING_BACK) > 0) refuse('has_refunds');
  return { parts: whole.parts.map((p, at) => (at === i ? p : NOTHING_BACK)), roundOff, positions };
}

/** Other notes of this device wait until this one is saved, so that no number is left out. */
async function nextNumber(act: Act) {
  const { tx, session, deviceId, now } = act;
  const { tenantId } = session;
  await lock(act, `credit:${deviceId ?? 'owner'}`);
  const mine = and(
    eq(t.creditSeries.tenantId, tenantId),
    // Without a device, each outlet has a series of its own.
    deviceId === null
      ? and(
          isNull(t.creditSeries.deviceId),
          sql`${t.creditSeries.outletId} IS NOT DISTINCT FROM app.own_outlet()`,
        )
      : eq(t.creditSeries.deviceId, deviceId),
  );
  const [newest] = await tx
    .select({
      series: t.creditSeries.series,
      isOurs: sql<boolean>`${t.creditSeries.madeIn} = app.this_database()`,
    })
    .from(t.creditSeries)
    .where(mine)
    .orderBy(desc(t.creditSeries.createdAt))
    .limit(1);
  const year = financialYear(now);
  if (newest?.isOurs === true) {
    const { series } = newest;
    const [row] = await tx
      .select({ last: max(t.creditNotes.sequence) })
      .from(t.creditNotes)
      .where(
        and(
          eq(t.creditNotes.tenantId, tenantId),
          eq(t.creditNotes.series, series),
          eq(t.creditNotes.financialYear, year),
        ),
      );
    const last = row?.last ?? 0;
    if (last < lastSequence(series)) return { series, financialYear: year, sequence: last + 1 };
  }

  const letters = deviceId === null ? '0' : await deviceLetters(act, deviceId);
  if (letters === null) throw new Error('A credit note from a device that is not there');
  const isTaken = async (series: string) =>
    (
      await tx
        .select({ id: t.creditSeries.id })
        .from(t.creditSeries)
        .where(and(eq(t.creditSeries.tenantId, tenantId), eq(t.creditSeries.series, series)))
    ).length > 0;
  const isFirst = newest === undefined && !(await wasRestored(act));
  let series = isFirst ? `C-${letters}` : `C-${letters}${codeFor(now, 0)}`;
  for (let n = 1; await isTaken(series); n++) series = `C-${letters}${codeFor(now, n)}`;
  await tx.insert(t.creditSeries).values({
    ...{ tenantId, id: randomUUID(), deviceId, series },
    ...(deviceId === null ? { outletId: sql`app.own_outlet()` } : {}),
  });
  return { series, financialYear: year, sequence: 1 };
}

/**
 * Saves the note with the next number. Call it before the refund or the removal is saved: the database
 * checks them together then.
 */
export async function giveNote(
  act: Act,
  bill: Bill,
  credit: Credit,
  because: { readonly refundId: string } | { readonly removalId: string },
): Promise<void> {
  const { tx, session, now } = act;
  const { tenantId } = session;
  const sum = (key: 'taxable' | 'cgst' | 'sgst' | 'vat') =>
    credit.parts.reduce((all, p) => all + p[key], 0);
  const totals = {
    taxablePaise: sum('taxable'),
    cgstPaise: sum('cgst'),
    sgstPaise: sum('sgst'),
    vatPaise: sum('vat'),
  };
  const given = credit.parts.reduce((all, p) => all + withTax(p), 0);
  // A service charge of nothing.
  if (given === 0 && credit.roundOff === 0) return;
  const number = await nextNumber(act);
  const id = randomUUID();
  await tx.insert(t.creditNotes).values({
    tenantId,
    id,
    billId: bill.row.id,
    ...because,
    ...number,
    number: formatNumber(number.series, number.financialYear, number.sequence),
    day: businessDate(now),
    ...totals,
    roundOffPaise: credit.roundOff,
    totalPaise: given + credit.roundOff,
    issuedAt: now,
  });
  const lines = credit.parts.flatMap((p, i) =>
    withTax(p) === 0
      ? []
      : [
          {
            tenantId,
            noteId: id,
            position: credit.positions[i] ?? 0,
            taxablePaise: p.taxable,
            cgstPaise: p.cgst,
            sgstPaise: p.sgst,
            vatPaise: p.vat,
          },
        ],
  );
  // None when only the rounding of the bill was left.
  if (lines.length > 0) await tx.insert(t.creditLines).values(lines);
  await act.log({
    action: 'bills.credit_note',
    recordId: id,
    amountPaise: given + credit.roundOff,
    details: { bill: bill.row.id },
  });
}
