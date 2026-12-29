import { expect, test } from 'vitest';
import { qrName, qrNote } from '../api/common';

test('a character the database cannot keep is refused', () => {
  expect(qrName.safeParse('Asha\0').success).toBe(false);
  expect(qrNote.safeParse('Less salt\0').success).toBe(false);
  expect(qrName.safeParse('Asha').success).toBe(true);
});
