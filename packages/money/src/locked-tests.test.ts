import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import locked from './locked-tests.json' with { type: 'json' };

/** The golden bills and carried tests are never edited, so a wrong result cannot be made "right". */
const dir = fileURLToPath(new URL('./carried/', import.meta.url));

test('the carried tests and golden bills are the originals', () => {
  const files = globSync('**/*.{test.ts,json}', { cwd: dir }).sort();
  const now = Object.fromEntries(
    files.map((f) => [
      f,
      createHash('sha256')
        .update(readFileSync(dir + f))
        .digest('hex'),
    ]),
  );
  expect(now).toEqual(locked);
});
