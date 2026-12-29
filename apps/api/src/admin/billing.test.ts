import { describe, expect, test } from 'vitest';
import { account, addMonths, dayInIndia, type PriceRow } from './billing';

const price = (at: string, paise: number, kind = 'paid', dockId = 'menu'): PriceRow => ({
  dockId,
  kind,
  pricePaise: paise,
  createdAt: new Date(`${at}T06:00:00Z`),
});

describe('dates', () => {
  test('are those of India', () => {
    expect(dayInIndia(new Date('2027-01-31T18:29:59Z'))).toBe('2027-01-31');
    expect(dayInIndia(new Date('2027-01-31T18:30:00Z'))).toBe('2027-02-01');
  });
  test('a month after the 31st', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-01-31', 2)).toBe('2027-03-31');
    expect(addMonths('2027-12-15', 1)).toBe('2028-01-15');
  });
});

describe('what is paid and due', () => {
  const rows = [price('2027-01-01', 50_000)];
  const jan = { from: '2027-01-01', to: '2027-01-31' };
  const march = { from: '2027-03-01', to: '2027-03-31' };

  test('nothing is due without a paid price', () => {
    expect(
      account(
        [price('2027-01-01', 0, 'free'), price('2027-01-01', 900, 'trial', 'qr')],
        [],
        '2027-05-01',
      ),
    ).toEqual({
      paidUntil: null,
      due: null,
    });
  });
  test('before any payment, from the day the price applied', () => {
    expect(account(rows, [], '2027-02-01')).toEqual({
      paidUntil: null,
      due: { from: '2027-01-01', months: 2, paise: 100_000 },
    });
  });
  test('paid up, and then the month after', () => {
    expect(account(rows, [jan], '2027-01-31')).toEqual({ paidUntil: '2027-01-31', due: null });
    expect(account(rows, [jan], '2027-02-01')).toEqual({
      paidUntil: '2027-01-31',
      due: { from: '2027-02-01', months: 1, paise: 50_000 },
    });
  });
  test('a month left out stays due', () => {
    expect(account(rows, [march, jan], '2027-03-15')).toEqual({
      paidUntil: '2027-01-31',
      due: { from: '2027-02-01', months: 1, paise: 50_000 },
    });
  });
  test('each month at the price it had', () => {
    const changed = [
      ...rows,
      price('2027-02-10', 70_000),
      price('2027-02-10', 30_000, 'paid', 'qr'),
    ];
    expect(account(changed, [jan], '2027-03-01').due).toEqual({
      from: '2027-02-01',
      months: 2,
      paise: 150_000,
    });
  });
  test('features that start again in the middle of a month count from that day', () => {
    const again = [...rows, price('2027-02-01', 0, 'removed'), price('2027-02-10', 50_000)];
    expect(account(again, [jan], '2027-02-09').due).toBeNull();
    expect(account(again, [jan], '2027-02-28').due).toEqual({
      from: '2027-02-10',
      months: 1,
      paise: 50_000,
    });
    expect(account(again, [jan], '2027-03-10').due?.months).toBe(2);
  });
  test('the months in which nothing was to be paid are not counted', () => {
    const removed = [...rows, price('2027-02-01', 0, 'removed')];
    expect(account(removed, [jan], '2027-06-01')).toEqual({ paidUntil: '2027-01-31', due: null });
  });
});
