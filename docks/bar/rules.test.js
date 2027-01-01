import { describe, expect, test } from 'vitest';
import { billOf, taxClassOf } from './calc';
import { bottlesText, pour, sellingAt } from './rules';
/** 11:00 to 23:30, on Saturday until 01:00, closed on Sunday. */
const evening = { from: 660, to: 1410 };
const HOURS = [null, ...Array(5).fill(evening), { from: 660, to: 60 }];
const india = (text) => new Date(`${text}:00+05:30`);
const at = (text, dry = []) => sellingAt(HOURS, dry.map((day) => ({ day, name: 'Dry' })), india(text));
describe('selling hours', () => {
    test('begin and end on the minute, in India', () => {
        // 28 December 2026 is a Monday.
        expect(at('2026-12-28T10:59')).toEqual({ open: false, why: 'closed_hours' });
        expect(at('2026-12-28T11:00')).toEqual({ open: true, until: india('2026-12-28T23:30') });
        expect(at('2026-12-28T23:29').open).toBe(true);
        expect(at('2026-12-28T23:30').open).toBe(false);
    });
    test('go on after midnight, also into a day that is closed', () => {
        expect(at('2027-01-02T23:59')).toEqual({ open: true, until: india('2027-01-03T01:00') });
        expect(at('2027-01-03T00:59').open).toBe(true);
        expect(at('2027-01-03T01:00').open).toBe(false);
        expect(at('2027-01-03T12:00').open).toBe(false);
    });
    test('a dry day is the whole day, and ends the evening before it at midnight', () => {
        expect(at('2026-12-28T12:00', ['2026-12-28'])).toMatchObject({ open: false, why: 'dry_day' });
        expect(at('2027-01-02T23:00', ['2027-01-03'])).toEqual({
            ...{ open: true, until: india('2027-01-03T00:00') },
        });
        expect(at('2027-01-03T00:30', ['2027-01-03'])).toMatchObject({ why: 'dry_day' });
    });
});
describe('bottles', () => {
    test('a peg comes from the open bottle, and the next one is opened when it runs out', () => {
        expect(pour({ ml: 1_500, closedBottles: 2 }, 750, 30, 1)).toEqual({
            ...{ ml: -30, closedBottles: -1, opened: 1 },
        });
        expect(pour({ ml: 1_470, closedBottles: 1 }, 750, 60, 2)).toEqual({
            ...{ ml: -120, closedBottles: 0, opened: 0 },
        });
        expect(pour({ ml: 760, closedBottles: 1 }, 750, 30, 1)).toMatchObject({ opened: 1 });
        // More than the records know of is still poured. A count puts it right.
        expect(pour({ ml: 10, closedBottles: 0 }, 750, 30, 1)).toMatchObject({ ml: -30, opened: 0 });
    });
    test('a whole bottle leaves closed', () => {
        expect(pour({ ml: 6_500, closedBottles: 10 }, 650, 650, 3)).toEqual({
            ...{ ml: -1_950, closedBottles: -3, opened: 0 },
        });
    });
    test('are told in words', () => {
        expect(bottlesText({ ml: 3_450, closedBottles: 4 }, 750)).toBe('4 bottles and 450 ml open');
        expect(bottlesText({ ml: 750, closedBottles: 1 }, 750)).toBe('1 bottle');
        expect(bottlesText({ ml: 0, closedBottles: 0 }, 750)).toBe('0 bottles');
    });
});
describe('an alcohol bill', () => {
    const rum = { name: 'Rum', sizeName: 'Peg', count: 2, unitPaise: 18_000 };
    const beer = { name: 'Lager', sizeName: 'Pint', count: 1, unitPaise: 25_050 };
    test('has each state tax on top, apart, and is rounded to the rupee', () => {
        const bill = billOf([
            { ...rum, taxClass: taxClassOf(2_000, false) },
            { ...beer, taxClass: taxClassOf(1_250, false) },
            { ...rum, count: 1, taxClass: taxClassOf(2_000, false) },
        ]);
        // 540.00 at 20% is 108.00, and 250.50 at 12.5% is 31.31.
        expect(bill).toMatchObject({
            ...{ subtotalPaise: 79_050, taxablePaise: 79_050, taxPaise: 13_931 },
            ...{ roundOffPaise: 19, totalPaise: 93_000 },
            taxes: [
                { percent: 12.5, taxablePaise: 25_050, taxPaise: 3_131 },
                { percent: 20, taxablePaise: 54_000, taxPaise: 10_800 },
            ],
        });
        expect(bill.lines.map((one) => one.count)).toEqual([3, 1]);
    });
    test('with the tax inside the price comes to the price', () => {
        const bill = billOf([{ ...rum, count: 1, taxClass: taxClassOf(2_000, true) }]);
        expect(bill).toMatchObject({ taxablePaise: 15_000, taxPaise: 3_000, totalPaise: 18_000 });
    });
    test('never knows GST', () => {
        expect(billOf([{ ...rum, taxClass: taxClassOf(0, false) }]).taxes).toEqual([]);
        expect(() => billOf([{ ...rum, taxClass: 'gst_5' }])).toThrow(RangeError);
    });
});
