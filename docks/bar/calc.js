import { computeFullBill, readTaxClass } from '@flicker/money';
/** The class of a drink with this rate. Never one of GST, which does not apply to alcohol. */
export const taxClassOf = (taxBp, inside) => taxBp === 0 ? 'exempt' : `vat_${taxBp}${inside ? '_incl' : ''}`;
export const isInside = (taxClass) => taxClass.endsWith('_incl');
export function billOf(poured) {
    // The same drink at the same price is one line, however often it was ordered.
    const lines = new Map();
    for (const { name, sizeName, count, unitPaise, taxClass } of poured) {
        const key = JSON.stringify([name, sizeName, unitPaise, taxClass]);
        const all = (lines.get(key)?.count ?? 0) + count;
        lines.set(key, {
            ...{ name, sizeName, count: all, unitPaise, taxClass },
            amountPaise: unitPaise * all,
        });
    }
    const billed = [...lines.values()];
    const bill = computeFullBill({
        lines: billed.map((one) => {
            const taxClass = readTaxClass(one.taxClass);
            if (taxClass === null || taxClass.kind === 'gst')
                throw new RangeError('Not a state tax');
            return { amount: one.amountPaise, taxClass };
        }),
        // Whether the restaurant is registered for GST changes nothing here.
        ...{ discount: null, regime: 'unregistered', serviceCharge: null, round: true },
    });
    const taxes = bill.vatTotals.map(({ rate, taxable, vat }) => ({
        ...{ percent: rate, taxablePaise: taxable, taxPaise: vat },
    }));
    return {
        lines: billed,
        taxes,
        subtotalPaise: bill.subtotal,
        taxablePaise: bill.taxable,
        taxPaise: bill.vat,
        roundOffPaise: bill.roundOff,
        totalPaise: bill.total,
    };
}
