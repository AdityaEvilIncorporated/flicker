import { describe, expect, it } from 'vitest';
import { recordsRoute } from './route';
import { actionText, plainLines, reasonText, rupees, stuckText, when } from './words';

describe('words for records', () => {
  it('names known and unknown actions', () => {
    expect(actionText('device.removed')).toBe('Device removed');
    expect(actionText('menu.item.sold_out')).toBe('Menu item sold out');
  });

  it('never shows a bare code as a reason', () => {
    expect(reasonText('dock_off')).toBe('That feature is switched off.');
    expect(reasonText('read_only')).toContain('once the feature works again');
    expect(reasonText('something_new')).toBe('Look at it before going on.');
    expect(reasonText(undefined)).toBe('Look at it before going on.');
  });

  it('gives a refusal without a reason its own words', () => {
    expect(stuckText(undefined)).toMatch(/^The server refused it/);
    expect(stuckText('accepted_differently')).toBe(reasonText('accepted_differently'));
  });

  it('reads out a record that no feature can describe, without ids', () => {
    const id = '3f2b8c1a-9d4e-4f6a-8b2c-1e5d7a9c0b3f';
    expect(
      plainLines({
        orderId: id,
        lines: [{ itemId: id, name: 'Dosa', quantity: 2, unitPricePaise: 4500 }],
        note: '',
      }),
    ).toEqual([{ text: 'name: Dosa, quantity: 2, unit price: ₹45' }]);
  });

  it('writes rupees the Indian way', () => {
    expect(rupees(12345000)).toBe('₹1,23,450');
    expect(rupees(4550)).toBe('₹45.50');
  });

  it('shows the time in India, with the day when it is not today', () => {
    const now = new Date('2026-12-29T06:00:00Z');
    expect(when('2026-12-28T19:00:00Z', now)).toBe('00:30');
    expect(when('2026-12-28T15:00:00Z', now)).toBe('28 Dec, 20:30');
  });

  it('knows its own addresses only', () => {
    expect(recordsRoute('#/records/scan')?.page).toBe('scan');
    expect(recordsRoute('#/records/other')).toBeUndefined();
    expect(recordsRoute('toString')).toBeUndefined();
  });
});
