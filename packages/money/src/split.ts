import { splitAmount } from './carried/core/gst.ts';

/** Split an amount into equal parts that add up exactly; the last part takes the leftover paise. */
export function splitEqually(paise: number, parts: number): number[] {
  if (!Number.isSafeInteger(paise) || paise < 0) throw new RangeError('Not a whole paise amount');
  if (!Number.isInteger(parts) || parts < 1 || parts > 100) {
    throw new RangeError('Split between 1 and 100 people');
  }
  return splitAmount(paise, parts);
}

/**
 * Split an amount by weights, such as what each person ate. The parts add up exactly: what is left
 * after rounding down goes to those who lost most by it, the earlier one first.
 */
export function splitByWeights(paise: number, weights: readonly number[]): number[] {
  if (!Number.isSafeInteger(paise) || paise < 0) throw new RangeError('Not a whole paise amount');
  if (weights.length < 1 || !weights.every((w) => Number.isSafeInteger(w) && w >= 0)) {
    throw new RangeError('The weights are not valid');
  }
  // Exact for any amount: the products can be larger than a number holds.
  const all = weights.reduce((sum, w) => sum + BigInt(w), 0n);
  if (all === 0n) return splitEqually(paise, weights.length);
  const shares = weights.map((w, i) => {
    const product = BigInt(paise) * BigInt(w);
    return { i, part: Number(product / all), lost: product % all };
  });
  let left = paise - shares.reduce((sum, s) => sum + s.part, 0);
  const byLoss = [...shares].sort((a, b) =>
    a.lost === b.lost ? a.i - b.i : a.lost > b.lost ? -1 : 1,
  );
  for (const share of byLoss) {
    if (left === 0) break;
    share.part += 1;
    left -= 1;
  }
  return shares.map((s) => s.part);
}
