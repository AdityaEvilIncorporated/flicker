import { expect, test } from 'vitest';
import { offerText, setupText, type Offer } from './data';

const offer = (setupPaise: number, wasPaise: number, setupPaidPaise = 0): Offer => ({
  seen: 'x',
  seenSetup: 'y',
  seenDeal: null,
  seenLegal: 'z',
  legal: { legalName: 'Sample Foods', address: '1 Sample Road', gstin: null, fssai: null },
  deal: null,
  newPrice: true,
  texts: [],
  versions: { terms: 1, privacy: 1, refunds: 1 },
  features: [],
  monthPaise: 300_00,
  afterTrialsPaise: 300_00,
  setupPaise,
  setupPaidPaise,
  was: { features: [], monthPaise: 300_00, setupPaise: wasPaise },
});

test('a setup cost that a yes makes due is never shown as agreed before', () => {
  expect(setupText(offer(5000_00, 0))).toBe('₹5,000');
  expect(offerText(offer(5000_00, 0))).toBe('₹5,000 once and ₹300 a month');
  expect(setupText(offer(5000_00, 5000_00))).toBe('₹5,000, as agreed before');
  expect(offerText(offer(5000_00, 5000_00))).toBe('₹300 a month');
});

test('what is paid of it is named, and no cost is no line', () => {
  expect(setupText(offer(8000_00, 5000_00, 5000_00))).toBe('₹8,000, of which ₹5,000 is paid');
  expect(setupText(offer(5000_00, 5000_00, 5000_00))).toBe('₹5,000, paid');
  expect(setupText(offer(0, 0))).toBeUndefined();
});
