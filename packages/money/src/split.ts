import { splitAmount } from './carried/core/gst.ts';

/** Split an amount into equal parts that add up exactly; the last part takes the leftover paise. */
export function splitEqually(paise: number, parts: number): number[] {
  if (!Number.isSafeInteger(paise) || paise < 0) throw new RangeError('Not a whole paise amount');
  if (!Number.isInteger(parts) || parts < 1 || parts > 100) {
    throw new RangeError('Split between 1 and 100 people');
  }
  return splitAmount(paise, parts);
}
