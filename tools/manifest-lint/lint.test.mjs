import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { lintDocks } from './lint.mjs';

const fixture = (name) => fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url));
const tempDirs = [];
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

function makeValidDock(root, id, number, extra = {}) {
  const dockDir = join(root, 'docks', id);
  mkdirSync(join(dockDir, 'db', 'migrations'), { recursive: true });
  writeFileSync(join(dockDir, 'package.json'), JSON.stringify({ name: `@flicker/dock-${id}` }));
  writeFileSync(
    join(dockDir, 'manifest.ts'),
    `export const manifest = ${JSON.stringify({
      id,
      number,
      name: `Dock ${id}`,
      screens: [],
      tables: [],
      capabilities: { provides: [], requires: [] },
      requiresDocks: [],
      events: { sends: [], consumes: [] },
      settings: {},
      setupQuestions: [],
      offline: { mode: 'none', qrSupported: false },
      behaviour: { alone: 'Alone.', whenOff: 'Off.' },
      ...extra,
    })};`,
  );
  return dockDir;
}

describe('manifest-lint', () => {
  test('valid fixture dock passes', () => {
    const result = lintDocks(fixture('valid'));
    expect(result.problems).toEqual([]);
    expect(result.docks).toEqual([{ id: 'good', name: 'Good Notes' }]);
  });

  test('rejects all cross-dock import, package.json, tsconfig, reference, and dynamic bypasses', () => {
    const { problems } = lintDocks(fixture('cross-import'));
    for (const needle of [
      'forbidden dock dependency "@flicker/dock-peer"',
      'forbidden dependency path "file:../peer"',
      'forbidden dock dependency alias "npm:@flicker/dock-alias@workspace:*"',
      'forbidden dock dependency alias "workspace:@flicker/dock-ws@*"',
      'forbidden imports path "../peer/api/index.ts"',
      'forbidden cross-dock target "/repo/docks/peer/api/index.ts"',
      'forbidden imports path "/outside/secret.ts"',
      'forbidden cross-dock target "file:///repo/docks/peer/api/index.ts"',
      'forbidden cross-dock target "pkg/docks/peer/api/index.ts"',
      'extends "../peer/tsconfig.json" escapes dock dir',
      'include entry "../peer/**/*.ts" escapes dock dir',
      'files entry "../peer/api/index.ts" escapes dock dir',
      'compilerOptions.baseUrl ".." escapes dock dir',
      'compilerOptions.paths["@peer/*"] target "../peer/*" escapes dock dir',
      'reference "../peer" escapes dock dir',
      'forbidden cross-dock path into dock "peer" via "../../peer/api/index.ts"',
      'forbidden cross-dock import "/repo/docks/peer/api/index.ts"',
      'forbidden cross-dock import "@flicker/dock-peer"',
      'forbidden cross-dock import "@flicker/dock-pkg-type"',
      'forbidden cross-dock path into dock "peer" via "../../peer/api"',
      'forbidden cross-dock import "@flicker/dock-dyn"',
      'forbidden cross-dock import "@flicker/dock-wrap"',
      'forbidden non-literal dynamic import/require',
      'forbidden cross-dock import "@flicker/dock-req"',
      'forbidden cross-dock import "@flicker/dock-global-req"',
      'forbidden cross-dock import "@flicker/dock-bracket-req"',
      'forbidden cross-dock import "@flicker/dock-resolve"',
      'forbidden createRequire import',
      'forbidden createRequire access',
      'forbidden createRequire() call',
      'forbidden import.meta.glob() call',
      'forbidden import.meta.globEager() call',
    ]) {
      expect(
        problems.some((p) => p.includes(needle)),
        `missing: ${needle}`,
      ).toBe(true);
    }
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

  test('rejects reserved id switches, unknown manifest keys, invalid package.json, dangling symlinks, and cross-dock migration clashes', () => {
    const root = mkdtempSync(join(tmpdir(), 'lint-extra-'));
    tempDirs.push(root);

    const baseMig = join(root, 'packages', 'db', 'migrations', 'data');
    mkdirSync(baseMig, { recursive: true });
    writeFileSync(join(baseMig, '0002_outlets.sql'), '');

    const d1 = makeValidDock(root, 'one', 1, { extraField: true });
    writeFileSync(join(d1, 'db', 'migrations', '0002_clash_base.sql'), '');
    writeFileSync(join(d1, 'db', 'migrations', '0040_shared.sql'), '');

    const d2 = makeValidDock(root, 'two', 2);
    writeFileSync(join(d2, 'db', 'migrations', '0040_clash_dock.sql'), '');

    const reserved = makeValidDock(root, 'switches', 3);
    writeFileSync(join(reserved, 'package.json'), '{not-valid-json');

    symlinkSync(join(root, 'nonexistent.sql'), join(d2, 'db', 'migrations', '0041_sym.sql'));

    const { problems } = lintDocks(root);
    expect(problems.some((p) => p.includes('unknown key "extraField"'))).toBe(true);
    expect(problems.some((p) => p.includes('duplicate migration number 0002'))).toBe(true);
    expect(problems.some((p) => p.includes('duplicate migration number 0040'))).toBe(true);
    expect(problems.some((p) => p.includes('folder name "switches" is reserved'))).toBe(true);
    expect(problems.some((p) => p.includes('invalid JSON'))).toBe(true);
    expect(problems.some((p) => p.includes('0041_sym.sql: must be a regular file'))).toBe(true);
  });
});
