/** Until there is billing, a price says whether tax is in it. */
export function taxWord(classes: readonly string[]): string {
  if (classes.length === 0) return 'before tax';
  const noTax = classes.filter((c) => c === 'exempt').length;
  if (noTax === classes.length) return 'no tax';
  const included = classes.filter((c) => c.endsWith('_incl')).length;
  if (included + noTax === classes.length) return 'tax included';
  return included > 0 ? 'some tax not included' : 'before tax';
}
