import { expect, test } from 'vitest';
import { addBills, keptPaise, rateName, toTaxes } from '../figures';

const amounts = (taxablePaise: number, half = 0, vatPaise = 0) => ({
  ...{ taxablePaise, cgstPaise: half, sgstPaise: half, vatPaise },
});
const none = amounts(0);

test('tax is put together by rate, less the credit notes', () => {
  const taxes = toTaxes([
    { regime: 'regular', taxClass: 'gst_18', billed: amounts(10_000, 900), credited: none },
    {
      ...{ regime: 'regular', taxClass: 'gst_5' },
      ...{ billed: amounts(100_000, 2_500), credited: amounts(20_000, 500) },
    },
    // The same rate, with the tax inside the price.
    { regime: 'regular', taxClass: 'gst_5_incl', billed: amounts(40_000, 1_000), credited: none },
    { regime: 'regular', taxClass: 'vat_2000', billed: amounts(5_000, 0, 1_000), credited: none },
    { regime: 'regular', taxClass: 'gst_0', billed: amounts(300), credited: none },
    { regime: 'regular', taxClass: 'exempt', billed: amounts(200), credited: none },
  ]);
  expect(taxes.rates.map((r) => [rateName(r), r.taxablePaise, r.cgstPaise, r.vatPaise])).toEqual([
    ['GST 5%', 120_000, 3_000, 0],
    ['GST 18%', 10_000, 900, 0],
    ['VAT 20%', 5_000, 0, 1_000],
    ['No tax', 500, 0, 0],
  ]);
  expect(taxes.all).toEqual(amounts(135_500, 3_900, 1_000));
  expect(taxes.credited).toEqual(amounts(20_000, 500));
});

test('sales without GST on the bill stand apart, and days with only refunds go below zero', () => {
  const taxes = toTaxes([
    { regime: 'composition', taxClass: 'gst_5', billed: amounts(7_000), credited: none },
    { regime: 'composition', taxClass: 'exempt', billed: amounts(1_000), credited: none },
    { regime: 'regular', taxClass: 'gst_5', billed: none, credited: amounts(2_000, 50) },
  ]);
  expect(taxes.withoutGst).toEqual([{ regime: 'composition', taxablePaise: 8_000 }]);
  expect(taxes.all).toEqual(amounts(-2_000, -50));
  expect(() =>
    toTaxes([{ regime: 'regular', taxClass: 'gst_x', billed: none, credited: none }]),
  ).toThrow();
});

test('days add up, and what was given back comes off', () => {
  const day = {
    ...{ bills: 2, taxablePaise: 10_000, cgstPaise: 250, sgstPaise: 250, vatPaise: 0 },
    ...{ roundOffPaise: -50, totalPaise: 10_450, discountPaise: 500, serviceChargePaise: 0 },
    ...{ refundedPaise: 1_000, chargeOffPaise: 200 },
  };
  const all = addBills([day, day]);
  expect(all).toMatchObject({ bills: 4, totalPaise: 20_900, roundOffPaise: -100 });
  expect(keptPaise(all)).toBe(18_500);
  expect(keptPaise(addBills([]))).toBe(0);
});
