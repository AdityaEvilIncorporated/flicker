import { expect, test } from 'vitest';
import { outletInput } from './index';

const id = '3f0e7a52-6c1b-4d8e-9a57-0b6f2c4d1e90';

test('an outlet needs an id and a name', () => {
  expect(outletInput.parse({ id, name: '  Main  ' })).toEqual({ id, name: 'Main' });
  expect(outletInput.safeParse({ id: '1', name: 'Main' }).success).toBe(false);
  expect(outletInput.safeParse({ id, name: '   ' }).success).toBe(false);
});

test('a name with a character that Postgres cannot keep is refused, and says why', () => {
  const { success, error } = outletInput.safeParse({ id, name: 'Ma\0in' });
  expect(success).toBe(false);
  expect(error?.issues.map((i) => i.message)).toEqual([
    'This has a character that cannot be saved',
  ]);
});

test('a browser cannot name the restaurant', () => {
  expect(outletInput.safeParse({ id, name: 'Main', tenantId: id }).success).toBe(false);
});
