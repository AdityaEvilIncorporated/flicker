import { expect, test } from 'vitest';
import { follow, wayBack, type Trail } from './way-back';

const walk = (...hashes: string[]) =>
  hashes.reduce<Trail | undefined>((trail, hash) => follow(trail, hash), undefined) as Trail;

test.each([
  ['Home has no arrow', ['#/d/menu/items', ''], undefined, undefined],
  ['a screen opened from Home', ['', '#/d/tables/plan'], '#/d/tables/floor', '#/'],
  ['a screen opened from Set up', ['#/setup', '#/d/tables/plan'], '#/d/tables/floor', '#/setup'],
  ['practice, opened from Set up', ['#/setup', '#/d/orders/pad/practice'], undefined, '#/setup'],
  ['staff, opened from Set up', ['#/setup', '#/settings/staff'], '#/settings', '#/setup'],
  ['a page of Settings', ['#/settings', '#/settings/staff'], '#/settings', '#/settings'],
  ['the plan, opened from Home', ['#/', '#/settings/plan'], '#/settings', '#/'],
  ['Set up, opened from Settings', ['#/settings', '#/setup'], undefined, '#/settings'],
  ['a page inside a screen', ['#/', '#/d/menu/items', '#/d/menu/items/i/1'], '#/x', '#/x'],
  ['one with no way back', ['#/', '#/d/menu/items', '#/d/menu/items/i/1'], undefined, undefined],
  [
    'back out of it',
    ['#/setup', '#/d/menu/items', '#/d/menu/items/i/1', '#/d/menu/items'],
    undefined,
    '#/setup',
  ],
  [
    'one screen from another',
    ['#/', '#/d/tables/floor', '#/d/tables/plan'],
    '#/d/tables/floor',
    '#/d/tables/floor',
  ],
  ['and on from there', ['#/setup', '#/d/tables/plan', '#/d/tables/floor'], undefined, '#/setup'],
  ['an address typed in', ['#/d/tables/plan'], '#/d/tables/floor', '#/d/tables/floor'],
  ['one that says nothing', ['#/d/tables/floor'], undefined, '#/'],
])('%s', (_, hashes, says, leads) => {
  expect(wayBack(walk(...hashes), { back: says })).toBe(leads);
});
