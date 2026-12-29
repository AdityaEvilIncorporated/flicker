/**
 * The price of `grams` of something sold by the kilogram, rounded once to the nearest paisa, with
 * half a paisa rounded up. The limits keep the multiplication exact.
 */
export function priceForWeight(paisePerKg: number, grams: number): number {
  if (!Number.isInteger(paisePerKg) || paisePerKg < 0 || paisePerKg > 1_000_000_000) {
    throw new RangeError('Not a price per kilogram in whole paise');
  }
  if (!Number.isInteger(grams) || grams < 1 || grams > 1_000_000) {
    throw new RangeError('Not a weight between 1 gram and 1,000 kilograms');
  }
  const thousandths = paisePerKg * grams;
  const rest = thousandths % 1000;
  return (thousandths - rest) / 1000 + (rest >= 500 ? 1 : 0);
}
