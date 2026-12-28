import { z } from 'zod';

/** The first five docks. A dock's folder, manifest and tables use the same id. */
export const DOCK_IDS = ['menu', 'orders', 'tables', 'kitchen', 'qr'] as const;
export type DockId = (typeof DOCK_IDS)[number];

export const id = z.uuid();
/** A name copied from another record, such as an item or a table. */
export const name = z.string().trim().min(1).max(120);
export const note = z.string().trim().min(1).max(300).nullable();
/** UTC, as `Date.toISOString()` writes it. */
export const moment = z.iso.datetime();

/** Whole paise. The limits keep every sum and every price times weight exact. */
export const unitPrice = z.int().min(0).max(1_000_000_000);
export const amountPaise = z.int().min(0).max(1_000_000_000_000);

/** How the customer gets the food. Each has its own price in Menu. */
export const channel = z.enum(['dine_in', 'parcel', 'delivery']);
export type Channel = z.infer<typeof channel>;

/** Pieces, or grams of something sold by weight. */
export const amount = z.discriminatedUnion('unit', [
  z.strictObject({ unit: z.literal('piece'), count: z.int().min(1).max(999) }),
  z.strictObject({ unit: z.literal('gram'), grams: z.int().min(1).max(1_000_000) }),
]);
export type Amount = z.infer<typeof amount>;

/**
 * A tax class code that `readTaxClass` in `@flicker/money` understands. The rate is part of the
 * code, so a copy keeps its rate when the restaurant changes its taxes.
 */
export const taxClass = z
  .string()
  .regex(/^(?:gst_(?:0|[1-9]|[1-4]\d|50)(?:_incl)?|vat_[1-9]\d{0,3}(?:_incl)?|exempt)$/);

export function noRepeats<T>(key: (entry: T) => string) {
  return (list: readonly T[]) => new Set(list.map(key)).size === list.length;
}

export const ids = z
  .array(id)
  .max(500)
  .refine(
    noRepeats((v: string) => v),
    'The same id is there twice',
  );

/** An item inside a combo, so that Kitchen can send each to its own station. */
export const comboPart = z.strictObject({
  itemId: id,
  categoryId: id,
  name,
  count: z.int().min(1).max(99),
});

const lineShape = {
  lineId: id,
  itemId: id,
  categoryId: id,
  name,
  variantName: name.nullable(),
  /** `unitPaise` is what one of this choice adds. It is already inside the line's own `unitPaise`. */
  choices: z
    .array(z.strictObject({ name, count: z.int().min(1).max(20), unitPaise: unitPrice }))
    .max(50),
  /** Empty unless the item is a combo. */
  parts: z.array(comboPart).max(50),
  amount,
  /** For one piece or one kilogram, with its choices. */
  unitPaise: unitPrice,
  /** For the whole amount. By weight it is rounded once, to the nearest paisa, by whoever priced it. */
  linePaise: amountPaise,
  taxClass,
  note,
};

type Priced = Pick<
  z.infer<z.ZodObject<typeof lineShape>>,
  'choices' | 'amount' | 'unitPaise' | 'linePaise'
>;

function addsUp(line: Priced): boolean {
  const choices = line.choices.reduce((sum, c) => sum + c.count * c.unitPaise, 0);
  if (choices > line.unitPaise) return false;
  if (line.amount.unit === 'piece') return line.linePaise === line.unitPaise * line.amount.count;
  return Math.abs(line.linePaise * 1000 - line.unitPaise * line.amount.grams) <= 500;
}
const addsUpMessage = 'The line price does not match its unit price and amount';

/** A chosen item with its price, as only Menu makes it. Pass it on unchanged. */
export const pricedLine = z.strictObject(lineShape).refine(addsUp, addsUpMessage);
export type PricedLine = z.infer<typeof pricedLine>;

const orderLineShape = {
  ...lineShape,
  /** Null for a line that staff typed because Menu is off. */
  itemId: id.nullable(),
  categoryId: id.nullable(),
  /** Null only for a typed line whose tax nobody has set. */
  taxClass: taxClass.nullable(),
  /** 1 is served first. Null: no courses. */
  course: z.int().min(1).max(9).nullable(),
  /** Kitchen waits with it until its course is released. */
  hold: z.boolean(),
};

function fromMenuOrTyped(line: {
  itemId: string | null;
  categoryId: string | null;
  taxClass: string | null;
}): boolean {
  if (line.itemId === null) return line.categoryId === null;
  return line.categoryId !== null && line.taxClass !== null;
}
const fromMenuMessage = 'A menu item needs its category and tax class';

function holdHasCourse(line: { hold: boolean; course: number | null }): boolean {
  return !line.hold || line.course !== null;
}
const holdMessage = 'Only a line with a course can be held';

/**
 * A line on an order. It holds copies of the name, choices, price and tax class, so a later menu
 * change never reaches it.
 */
export const orderLine = z
  .strictObject(orderLineShape)
  .refine(addsUp, addsUpMessage)
  .refine(fromMenuOrTyped, fromMenuMessage)
  .refine(holdHasCourse, holdMessage);
export type OrderLine = z.infer<typeof orderLine>;

/** A line as Orders gives it back. A cancelled line stays, with its reason. */
export const orderLineView = z
  .strictObject({
    ...orderLineShape,
    cancelled: z.strictObject({ at: moment, reason: name }).nullable(),
  })
  .refine(addsUp, addsUpMessage)
  .refine(fromMenuOrTyped, fromMenuMessage)
  .refine(holdHasCourse, holdMessage);
export type OrderLineView = z.infer<typeof orderLineView>;

/** A line for the kitchen: the same, without prices or tax. */
export const ticketLine = z
  .strictObject({
    lineId: id,
    itemId: orderLineShape.itemId,
    categoryId: orderLineShape.categoryId,
    name,
    variantName: orderLineShape.variantName,
    choices: z.array(z.strictObject({ name, count: z.int().min(1).max(20) })).max(50),
    parts: orderLineShape.parts,
    amount,
    note,
    course: orderLineShape.course,
    hold: orderLineShape.hold,
  })
  .refine(holdHasCourse, holdMessage);
export type TicketLine = z.infer<typeof ticketLine>;

export function toTicketLine(line: OrderLine): TicketLine {
  return {
    lineId: line.lineId,
    itemId: line.itemId,
    categoryId: line.categoryId,
    name: line.name,
    variantName: line.variantName,
    choices: line.choices.map((c) => ({ name: c.name, count: c.count })),
    parts: line.parts,
    amount: line.amount,
    note: line.note,
    course: line.course,
    hold: line.hold,
  };
}

/** 1 to 200 entries, each with its own line id. */
export function linesOf<S extends z.ZodType<{ lineId: string }>>(line: S) {
  return z
    .array(line)
    .min(1)
    .max(200)
    .refine(
      noRepeats((l: { lineId: string }) => l.lineId),
      'The same line is there twice',
    );
}
