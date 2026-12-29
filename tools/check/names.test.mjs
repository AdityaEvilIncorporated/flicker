import { execFileSync } from 'node:child_process';
import { expect, test } from 'vitest';

/**
 * Names that are the same once capitals and the ending are ignored, but are not the same. On a Mac,
 * where the release is built, `./Install` then finds install.ts instead of Install.tsx.
 */
function clashes(files) {
  const seen = new Map();
  for (const file of files) {
    const name = file.replace(/(?<=[^/])\.[^./]+$/, '');
    // A folder clashes too: on a Mac both would be one.
    for (let path = name; path; path = path.slice(0, Math.max(0, path.lastIndexOf('/')))) {
      const key = path.toLowerCase();
      seen.set(key, (seen.get(key) ?? new Set()).add(path));
    }
  }
  return [...seen.values()].filter((s) => s.size > 1).map((s) => [...s].join(' and '));
}

test('finds names that a Mac takes for the same', () => {
  expect(clashes(['a/Install.tsx', 'a/install.ts'])).toEqual(['a/Install and a/install']);
  expect(clashes(['Shop/a.ts', 'shop/b.ts'])).toEqual(['Shop and shop']);
  expect(clashes(['a/one.ts', 'a/one.test.ts', 'b/One.ts', 'a/one.css'])).toEqual([]);
});

test('no two files have names that a Mac takes for the same', () => {
  const root = new URL('../..', import.meta.url);
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  expect(clashes(files.split('\0').filter(Boolean))).toEqual([]);
});
