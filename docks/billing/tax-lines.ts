import { readTaxClass } from '@flicker/money';

type Taxed = {
  readonly taxClass: string;
  readonly cgstPaise: number;
  readonly sgstPaise: number;
};

export interface TaxLine {
  readonly name: string;
  readonly paise: number;
}

const percent = (basisPoints: number) => `${basisPoints / 100}%`;

/**
 * The taxes of a bill by rate. What comes on top is apart from what the prices have in them already:
 * put together, the figures would not seem to add up.
 */
export function taxLines({
  lines,
  serviceCharge,
}: {
  readonly lines: readonly (Taxed & { readonly vatPaise: number })[];
  readonly serviceCharge: Taxed | null;
}): {
  readonly added: readonly TaxLine[];
  readonly included: readonly TaxLine[];
} {
  const added = new Map<string, number>();
  const included = new Map<string, number>();
  const parts = [...lines, ...(serviceCharge === null ? [] : [{ ...serviceCharge, vatPaise: 0 }])];
  for (const { taxClass, cgstPaise, sgstPaise, vatPaise } of parts) {
    const tax = readTaxClass(taxClass);
    if (tax === null || !('rateBp' in tax)) continue;
    const to = tax.inclusive ? included : added;
    const put = (name: string, paise: number) => {
      if (paise !== 0) to.set(name, (to.get(name) ?? 0) + paise);
    };
    put(`CGST ${percent(tax.rateBp / 2)}`, cgstPaise);
    put(`SGST ${percent(tax.rateBp / 2)}`, sgstPaise);
    put(`VAT ${percent(tax.rateBp)}`, vatPaise);
  }
  const list = (from: Map<string, number>) => [...from].map(([name, paise]) => ({ name, paise }));
  return { added: list(added), included: list(included) };
}
