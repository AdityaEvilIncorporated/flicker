import { expect, test } from 'vitest';
import { computeTaxBill, readTaxClass, type TaxRegime } from './index.ts';
import { billToDoc, documentLines } from './receipt.ts';

/** The printed text of a food and liquor bill: ₹200 food at 5% GST, ₹500 liquor at 20% VAT. */
function print(regime: TaxRegime) {
  const codes = ['gst_5', 'vat_2000'].map((code) => {
    const c = readTaxClass(code);
    if (!c) throw new Error(code);
    return c;
  });
  const amounts = [20000, 50000];
  const bill = computeTaxBill(
    codes.map((taxClass, i) => ({ taxClass, amount: amounts[i] ?? 0 })),
    null,
    regime,
  );
  const doc = billToDoc({
    invoice: 'A1/2627/00001',
    status: 'paid',
    table: 'T1',
    date: '28-12-2026',
    time: '20:15',
    restaurant: { name: 'Test Bar', address: '1 Test Road', gstin: '08ABCDE1234F1Z5', fssai: null },
    lines: ['Dal', 'Rum'].map((name, i) => ({
      name,
      variant: null,
      qty: 1,
      rate: amounts[i] ?? 0,
      amount: amounts[i] ?? 0,
    })),
    subtotal: bill.subtotal,
    discount: 0,
    discountKind: null,
    discountValue: null,
    taxes: bill.taxes,
    taxRegime: regime,
    vatTotals: bill.vatTotals,
    roundOff: bill.roundOff,
    total: bill.total,
    payments: [],
  });
  return documentLines(doc)
    .map((l) => l.text.trim().replace(/ {2,}/g, ' | '))
    .join('\n');
}

test('a GST restaurant prints a tax invoice with GST and VAT rows', () => {
  const text = print('regular');
  expect(text).toContain('TAX INVOICE');
  expect(text).toContain('GSTIN: 08ABCDE1234F1Z5');
  expect(text).toContain('CGST 2.5% | 5.00');
  expect(text).toContain('SGST 2.5% | 5.00');
  expect(text).toContain('VAT 20% | 100.00');
  expect(text).toContain('TOTAL | Rs. 810.00');
});

test('a composition restaurant prints a bill of supply with the legal note and no GST', () => {
  const text = print('composition');
  expect(text).toContain('BILL OF SUPPLY');
  expect(text).toContain('Composition taxable person');
  expect(text).toContain('GSTIN: 08ABCDE1234F1Z5');
  expect(text).toContain('VAT 20% | 100.00');
  expect(text).toContain('TOTAL | Rs. 800.00');
  expect(text).not.toMatch(/TAX INVOICE|CGST|SGST/);
});

test('an unregistered restaurant prints no GSTIN and no GST', () => {
  const text = print('unregistered');
  expect(text).toContain('BILL OF SUPPLY');
  expect(text).toContain('TOTAL | Rs. 800.00');
  expect(text).not.toMatch(/TAX INVOICE|GSTIN|CGST|SGST|Composition/);
});
