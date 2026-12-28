import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { lintDocks } from './lint.mjs';

const fixture = (name) => fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url));

describe('manifest-lint', () => {
  test('valid fixture dock passes', () => {
    const result = lintDocks(fixture('valid'));
    expect(result.problems).toEqual([]);
    expect(result.docks).toEqual([{ id: 'good', name: 'Good Notes' }]);
  });

  test('rejects static, relative, dynamic, require, and package.json cross-dock imports', () => {
    const { problems } = lintDocks(fixture('cross-import'));
    expect(problems.some((p) => p.includes('forbidden dock dependency "@flicker/dock-peer"'))).toBe(
      true,
    );
    expect(
      problems.some((p) => p.includes('forbidden cross-dock import "@flicker/dock-peer"')),
    ).toBe(true);
    expect(problems.some((p) => p.includes('forbidden relative import into dock "peer"'))).toBe(
      true,
    );
    expect(
      problems.some((p) => p.includes('forbidden cross-dock import "@flicker/dock-dyn"')),
    ).toBe(true);
    expect(
      problems.some((p) => p.includes('forbidden cross-dock import "@flicker/dock-req"')),
    ).toBe(true);
  });

  test('rejects unsafe names (&), >3 setup questions, bad table names, and self-dependency', () => {
    const { problems } = lintDocks(fixture('bad-manifest'));
    expect(problems.some((p) => p.includes('must not contain &, <, or >'))).toBe(true);
    expect(problems.some((p) => p.includes('at most 3 setup questions'))).toBe(true);
    expect(problems.some((p) => p.includes('must start with "dk_bad_manifest_"'))).toBe(true);
    expect(problems.some((p) => p.includes('cannot require itself'))).toBe(true);
  });

  test('rejects id/folder mismatch and duplicate dock numbers', () => {
    const { problems } = lintDocks(fixture('duplicates'));
    expect(problems.some((p) => p.includes('must match folder name "alpha"'))).toBe(true);
    expect(problems.some((p) => p.includes('dock number 50 already used'))).toBe(true);
  });
});
