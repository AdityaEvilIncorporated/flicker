import type { OrderLine, OrderStage } from '@flicker/schemas';

/** Nothing can be added to or cancelled on an order in one of these. It may still be unpaid. */
export const FINISHED: ReadonlySet<OrderStage> = new Set(['served', 'collected', 'cancelled']);
/** The kitchen may have begun, so cancelling needs a manager. */
export const IN_KITCHEN: ReadonlySet<OrderStage> = new Set(['accepted', 'preparing', 'ready']);

/**
 * What staff may tap next. A small place without Kitchen goes straight from accepted to handed over.
 * Placing, paying and cancelling have rules of their own. Ready can go back: something was missing.
 */
const NEXT: Partial<Record<OrderStage, readonly OrderStage[]>> = {
  accepted: ['preparing', 'ready', 'served', 'collected'],
  preparing: ['ready', 'served', 'collected'],
  ready: ['preparing', 'served', 'collected'],
};

export function mayStep(from: OrderStage, to: OrderStage, atTable: boolean): boolean {
  if (to === (atTable ? 'collected' : 'served')) return false;
  return NEXT[from]?.includes(to) === true;
}

export interface MoneySoFar {
  readonly totalPaise: number;
  /** What staff marked as paid, one entry for each tap. */
  readonly marks: readonly { readonly amountPaise: number }[];
}
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
export const paidPaise = (order: Pick<MoneySoFar, 'marks'>) =>
  sum(order.marks.map((m) => m.amountPaise));
/** Something added after paying makes the order unpaid again. */
export const isPaid = (order: MoneySoFar) =>
  order.marks.length > 0 && paidPaise(order) >= order.totalPaise;

/** From what the kitchen says about each line that is still wanted. Undefined: it has not begun. */
export function stageFromKitchen(
  states: readonly ('new' | 'preparing' | 'ready' | 'served' | 'cancelled' | undefined)[],
  atTable: boolean,
): OrderStage | undefined {
  if (states.length === 0) return undefined;
  if (atTable && states.every((s) => s === 'served')) return 'served';
  if (states.every((s) => s === 'ready' || s === 'served')) return 'ready';
  const begun = states.some((s) => s === 'preparing' || s === 'ready' || s === 'served');
  return begun ? 'preparing' : undefined;
}

export interface TokenNumber {
  /** The India day it was given out. */
  readonly day: string;
  readonly letter: string;
  readonly number: number;
}
export const formatNumber = (n: Pick<TokenNumber, 'letter' | 'number'>) =>
  `${n.letter}-${n.number}`;

export type SentLine = Pick<
  OrderLine,
  'lineId' | 'itemId' | 'amount' | 'note' | 'course' | 'hold'
> &
  Partial<
    Pick<
      OrderLine,
      | 'categoryId'
      | 'name'
      | 'variantName'
      | 'choices'
      | 'parts'
      | 'unitPaise'
      | 'linePaise'
      | 'taxClass'
    >
  >;

const quantity = (a: OrderLine['amount']) => (a.unit === 'piece' ? a.count : a.grams);

const sameChoices = (a: OrderLine['choices'], b: OrderLine['choices']) =>
  a.length === b.length &&
  a.every(
    (c, i) => c.name === b[i]?.name && c.count === b[i]?.count && c.unitPaise === b[i]?.unitPaise,
  );

const sameParts = (a: OrderLine['parts'], b: OrderLine['parts']) =>
  a.length === b.length &&
  a.every(
    (p, i) =>
      p.itemId === b[i]?.itemId &&
      p.categoryId === b[i]?.categoryId &&
      p.name === b[i]?.name &&
      p.count === b[i]?.count,
  );

/** Whether a line that was sent is the one already on the order, and not another with its id. */
export function isSameLine(sent: SentLine, saved: OrderLine): boolean {
  return (
    sent.lineId === saved.lineId &&
    sent.itemId === saved.itemId &&
    sent.amount.unit === saved.amount.unit &&
    quantity(sent.amount) === quantity(saved.amount) &&
    sent.note === saved.note &&
    sent.course === saved.course &&
    sent.hold === saved.hold &&
    (sent.categoryId === undefined || sent.categoryId === saved.categoryId) &&
    (sent.name === undefined || sent.name === saved.name) &&
    (sent.variantName === undefined || sent.variantName === saved.variantName) &&
    (sent.choices === undefined || sameChoices(sent.choices, saved.choices)) &&
    (sent.parts === undefined || sameParts(sent.parts, saved.parts)) &&
    (sent.unitPaise === undefined || sent.unitPaise === saved.unitPaise) &&
    (sent.linePaise === undefined || sent.linePaise === saved.linePaise) &&
    (sent.taxClass === undefined || sent.taxClass === saved.taxClass)
  );
}

/**
 * A line as a device saved it, to compare with the same one that arrived with internet. That one has
 * the names of Menu at that moment, and Menu may have renamed an item since the device looked.
 */
export function fromDevice(line: SentLine): SentLine {
  if (line.itemId === null) return line;
  const { lineId, itemId, amount, note, course, hold, unitPaise, linePaise } = line;
  return {
    ...{ lineId, itemId, amount, note, course, hold },
    ...(unitPaise === undefined ? {} : { unitPaise }),
    ...(linePaise === undefined ? {} : { linePaise }),
  };
}

/** The same lines, no more and no fewer, in any order. */
export function areSameLines(sent: readonly SentLine[], saved: readonly OrderLine[]): boolean {
  if (sent.length !== saved.length) return false;
  const byId = new Map(saved.map((l) => [l.lineId, l]));
  return sent.every((s) => {
    const line = byId.get(s.lineId);
    return line !== undefined && isSameLine(s, line);
  });
}
