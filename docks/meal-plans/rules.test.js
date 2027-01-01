import { expect, test } from 'vitest';
import { addDays, choosePass, stateOf, timeNow, worthLeft } from './rules';
const TODAY = '2026-12-28';
const pass = (more = {}) => ({
    ...{ ended: false, left: 5, paused: false, firstDay: '2026-12-01', lastDay: '2026-12-30' },
    ...{ times: ['lunch', 'dinner'] },
    ...more,
});
test('a plan runs from its first day to its last, both included', () => {
    expect(stateOf(pass({ firstDay: TODAY }), TODAY)).toBe('running');
    expect(stateOf(pass({ lastDay: TODAY }), TODAY)).toBe('running');
    expect(stateOf(pass({ firstDay: '2026-12-29' }), TODAY)).toBe('waiting');
    expect(stateOf(pass({ lastDay: '2026-12-27' }), TODAY)).toBe('over');
    expect(stateOf(pass({ left: 0 }), TODAY)).toBe('used_up');
    expect(stateOf(pass({ paused: true }), TODAY)).toBe('paused');
    expect(stateOf(pass({ ended: true, paused: true, left: 0 }), TODAY)).toBe('ended');
});
test('a meal comes from the plan that ends first, and never from one that cannot be used', () => {
    const [soon, later] = [pass({ lastDay: '2026-12-29' }), pass({ lastDay: '2027-01-20' })];
    expect(choosePass([later, soon], 'lunch', TODAY)).toBe(soon);
    const unusable = [
        pass({ paused: true, lastDay: TODAY }),
        pass({ times: ['breakfast'], lastDay: TODAY }),
    ];
    expect(choosePass([...unusable, later], 'lunch', TODAY)).toBe(later);
    expect(choosePass([later], 'breakfast', TODAY)).toBe('wrong_time');
    expect(choosePass([pass({ left: 0 }), pass({ paused: true })], 'lunch', TODAY)).toBe('paused');
    expect(choosePass([], 'lunch', TODAY)).toBe('no_plan');
});
test('what is left is worth whole rupees, rounded down', () => {
    expect(worthLeft({ pricePaise: 300_000, meals: 30, left: 10 })).toBe(100_000);
    expect(worthLeft({ pricePaise: 100_000, meals: 30, left: 1 })).toBe(3_300);
    expect(worthLeft({ pricePaise: 100_000, meals: 30, left: 0 })).toBe(0);
});
test('days and hours are those in India', () => {
    expect(addDays('2026-12-28', 5)).toBe('2027-01-02');
    expect(timeNow(new Date('2026-12-28T05:29:00Z'))).toBe('breakfast');
    expect(timeNow(new Date('2026-12-28T05:30:00Z'))).toBe('lunch');
    expect(timeNow(new Date('2026-12-28T11:30:00Z'))).toBe('dinner');
});
