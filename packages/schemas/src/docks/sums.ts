import { z } from 'zod';
import { amountPaise, id, moment, name } from './common';

/** What several docks add up for reports. Days are days in India, and both ends are in it. */

/** More than that many days at once are refused by whoever asks. */
export const MAX_REPORT_DAYS = 366;
export const daySpan = z
  .strictObject({ fromDay: z.iso.date(), toDay: z.iso.date() })
  .refine(({ fromDay, toDay }) => {
    const days = (Date.parse(toDay) - Date.parse(fromDay)) / 86_400_000 + 1;
    return days >= 1 && days <= MAX_REPORT_DAYS;
  }, `From 1 to ${MAX_REPORT_DAYS} days`);

const howMany = z.int().min(0);

/** One thing that was sold, with its size. Two sizes, or two names, are two. */
export const soldItem = z.strictObject({
  name,
  variantName: name.nullable(),
  unit: z.enum(['piece', 'gram']),
  /** Pieces or grams. */
  quantity: howMany,
  amountPaise,
});
export type SoldItem = z.infer<typeof soldItem>;

/** How much there was in an hour of the day, on all these days together. */
export const hourCount = z.strictObject({
  /** 1 is Monday. */
  weekday: z.int().min(1).max(7),
  hour: z.int().min(0).max(23),
  count: howMany,
});
export type HourCount = z.infer<typeof hourCount>;

/** Something that made a bill or an order less, or more, and who did it. */
export const changeEntry = z.strictObject({
  id,
  /** The bill's number, or what staff call the order. */
  title: z.string().min(1).max(200),
  /** What it was about, such as a dish or a table. */
  about: z.string().min(1).max(200).nullable(),
  at: moment,
  amountPaise,
  reason: z.string().min(1).max(300).nullable(),
  /** Null for an owner without a device. */
  staffId: id.nullable(),
  /** The manager who allowed it. */
  approvedBy: id.nullable(),
});
export type ChangeEntry = z.infer<typeof changeEntry>;

/** The id of the last one that was given, to ask for more. */
export const changesAfter = id.nullable();
export const changesLimit = z.int().min(1).max(500);
/** The newest first. `total` and `totalPaise` are of all of them. */
export const changeList = z.strictObject({
  changes: z.array(changeEntry),
  total: howMany,
  totalPaise: amountPaise,
});
export type ChangeList = z.infer<typeof changeList>;
