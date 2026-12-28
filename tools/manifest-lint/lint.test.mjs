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
    expect(result.docks).toEqual([{ id: 'good', name: 'Good Notes', tables: ['dk_good_notes'] }]);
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

  test('rejects ways to reach a dock through a path, a renamed package, an app or a shared package', () => {
    const root = mkdtempSync(join(tmpdir(), 'lint-reach-'));
    tempDirs.push(root);
    const write = (file, text) => {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    const pkg = (name, dependencies = {}) => JSON.stringify({ name, dependencies });

    write('packages/ok/package.json', pkg('@flicker/ok', { zod: '4.6.7' }));
    write('packages/ok/src/index.ts', `export * from './other';`);
    makeValidDock(root, 'peer', 1);
    const own = makeValidDock(root, 'own', 2);
    write(
      'docks/own/package.json',
      pkg('@flicker/dock-own', { '@flicker/ok': 'workspace:*', zod: '4.6.7', hono: '^5.0.0-rc.1' }),
    );
    mkdirSync(join(own, 'tests'));
    writeFileSync(join(own, 'tests', 'a.test.ts'), `new URL('../db/migrations', import.meta.url);`);
    expect(lintDocks(root).problems).toEqual([]);

    write('apps/api/package.json', pkg('@flicker/api'));
    write(
      'packages/leak/package.json',
      pkg('@flicker/leak', { '@flicker/dock-peer': 'workspace:*' }),
    );
    write('packages/leak/src/index.ts', `export * from '../../../docks/peer/api';`);
    write('docks/peer/package.json', pkg('neighbour'));
    write(
      'docks/own/package.json',
      pkg('@flicker/dock-own', {
        a: 'workspace:../peer',
        b: '../peer',
        c: 'github:someone/peer',
        '@flicker/api': 'workspace:*',
      }),
    );
    write('docks/own/api/index.ts', `export * from '../../../packages/leak/src/index';`);
    write(
      'docks/own/api/tricks.ts',
      `new Worker(new URL('../../peer/api/worker.ts', import.meta.url));
       vi.importActual('../../peer/api/actual');
       const { createRequire: load } = process.getBuiltinModule('node:module');`,
    );
    const { problems } = lintDocks(root);
    for (const needle of [
      'packages/leak/package.json: forbidden dock dependency "@flicker/dock-peer"',
      'packages/leak/src/index.ts: forbidden cross-dock path into dock "peer"',
      'docks/peer/package.json: name must be "@flicker/dock-peer"',
      'not "workspace:../peer"',
      'not "../peer"',
      'not "github:someone/peer"',
      'forbidden dependency "@flicker/api"',
      'forbidden path "../../../packages/leak/src/index" leaving docks/own',
      'via "../../peer/api/worker.ts"',
      'via "../../peer/api/actual"',
      'tricks.ts: forbidden createRequire import',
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
