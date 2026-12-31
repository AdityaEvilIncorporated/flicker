import type { Bill } from './model';

/** What can still be given back of one line, with its tax and less its discount. */
export interface Refundable {
  readonly position: number;
  readonly wholePaise: number;
  readonly leftPaise: number;
  /** Pieces on the line. What is sold by weight goes back as one. */
  readonly of: number;
  /** How many of them can still be chosen. */
  readonly most: number;
}

const withTax = (p: {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  vatPaise: number;
}) => p.taxablePaise + p.cgstPaise + p.sgstPaise + p.vatPaise;

export function refundableLines({
  lines,
  creditNotes = [],
}: Pick<Bill, 'lines' | 'creditNotes'>): Refundable[] {
  const given = creditNotes.flatMap((n) => n.lines);
  return lines.map((line) => {
    const { position, amount } = line;
    const wholePaise = withTax(line);
    const before = given.filter((g) => g.position === position);
    const leftPaise = wholePaise - before.reduce((sum, g) => sum + withTax(g), 0);
    const of = amount.unit === 'piece' ? amount.count : 1;
    // Each time before was rounded by less than a paisa.
    const most =
      leftPaise <= 0
        ? 0
        : Math.min(of, Math.max(1, Math.ceil(((leftPaise - before.length) * of) / wholePaise)));
    return { position, wholePaise, leftPaise, of, most };
  });
}

/** For this many pieces. All that can be chosen is all that is left. */
export const forPieces = ({ wholePaise, leftPaise, of, most }: Refundable, count: number) =>
  count >= most ? leftPaise : Math.min(leftPaise, Math.round((wholePaise * count) / of));

/** What is left of the service charge, with its tax. Refunds of an amount may have used it up. */
function chargeLeft({
  serviceCharge: charge,
  creditNotes = [],
}: Pick<Bill, 'creditNotes' | 'serviceCharge'>) {
  if (charge === null || charge.takenOff !== null) return 0;
  const given = creditNotes.flatMap((n) => n.lines).filter((l) => l.position === 0);
  const whole = charge.amountPaise + charge.cgstPaise + charge.sgstPaise;
  return given.reduce((left, g) => left - withTax(g), whole);
}

/**
 * What to send for the chosen pieces. When nothing else is left on the bill it is all of it, with the
 * rounding, and no lines are named.
 */
export function refundOf(
  bill: Pick<Bill, 'lines' | 'creditNotes' | 'serviceCharge' | 'payablePaise' | 'refundedPaise'>,
  chosen: ReadonlyMap<number, number>,
): { amountPaise: number; lines: { position: number; amountPaise: number }[] | null } {
  const rows = refundableLines(bill);
  const lines = rows.flatMap((row) => {
    const amountPaise = forPieces(row, chosen.get(row.position) ?? 0);
    const count = chosen.get(row.position) ?? 0;
    return count > 0 && amountPaise > 0 ? [{ position: row.position, amountPaise }] : [];
  });
  const amountPaise = lines.reduce((sum, l) => sum + l.amountPaise, 0);
  const hasCharge = chargeLeft(bill) > 0;
  const isAll =
    !hasCharge && lines.length > 0 && rows.every((r) => (chosen.get(r.position) ?? 0) >= r.most);
  return isAll
    ? { amountPaise: bill.payablePaise - bill.refundedPaise, lines: null }
    : { amountPaise, lines };
}
