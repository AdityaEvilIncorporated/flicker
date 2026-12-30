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

  test('checks the docks that a dock uses when they are there', () => {
    const root = mkdtempSync(join(tmpdir(), 'lint-uses-'));
    tempDirs.push(root);
    makeValidDock(root, 'one', 1, { usesDocks: ['two', 'not-built-yet'] });
    expect(lintDocks(root).problems).toEqual([]);
    makeValidDock(root, 'two', 2, { requiresDocks: ['one'], usesDocks: ['one', 'two', 'X', 'X'] });
    makeValidDock(root, 'three', 3, { usesDocks: 'one' });
    const label = 'docks/two/manifest.ts';
    expect(lintDocks(root).problems.sort()).toEqual([
      'docks/three/manifest.ts: usesDocks must be an array of dock ids',
      `${label}: "one" is in requiresDocks, so leave it out of usesDocks`,
      `${label}: dock cannot use itself`,
      `${label}: duplicate usesDocks entry "X"`,
      `${label}: invalid usesDocks entry "X"`,
      `${label}: invalid usesDocks entry "X"`,
    ]);
  });

  test('a setup question may list its answers, in words', () => {
    const root = mkdtempSync(join(tmpdir(), 'lint-choices-'));
    tempDirs.push(root);
    const ask = (choices) => [{ key: 'mode', prompt: 'Which one?', choices }];
    const [a, b] = [
      { value: 'a', label: 'First' },
      { value: 'b', label: 'Second' },
    ];
    makeValidDock(root, 'one', 1, { setupQuestions: ask([a, b]) });
    makeValidDock(root, 'two', 2, { setupQuestions: ask([a]) });
    makeValidDock(root, 'three', 3, { setupQuestions: ask([a, { value: 'b', label: ' ' }]) });
    expect(lintDocks(root).problems.sort()).toEqual([
      'docks/three/manifest.ts: setup question "mode" needs two or more choices, in words',
      'docks/two/manifest.ts: setup question "mode" needs two or more choices, in words',
    ]);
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

  test('a dock migration may only do what is on the list, to its own tables', () => {
    const root = mkdtempSync(join(tmpdir(), 'lint-sql-'));
    tempDirs.push(root);
    const dirs = {
      table: makeValidDock(root, 'table', 1),
      'table-map': makeValidDock(root, 'table-map', 2),
    };
    const problemsFor = (sql, dock = 'table') => {
      const file = join(dirs[dock], 'db', 'migrations', '0050_x.sql');
      writeFileSync(file, sql);
      const { problems } = lintDocks(root);
      rmSync(file);
      return problems;
    };

    for (const sql of [
      `-- Unlike dk_table_map_x and dk_other_x
       CREATE TABLE dk_table_seats (tenant_id uuid, FOREIGN KEY (tenant_id) REFERENCES outlets);
       CREATE UNIQUE INDEX seats ON dk_table_seats (tenant_id);
       SELECT app.protect('dk_table_seats');
       GRANT SELECT, INSERT, UPDATE (a, b) ON dk_table_seats, public."dk_table_b" TO flicker_app;`,
      `SELECT app.forget_with_customer('dk_table_seats', 'note')`,
      'ALTER TABLE ONLY dk_table_seats ADD COLUMN b int',
      'UPDATE dk_table_seats SET b = 1',
      `CREATE OR REPLACE FUNCTION dk_table_f() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN /* not dk_other_x */ NEW.b := 1; RETURN NEW; END $$;
       REVOKE EXECUTE ON FUNCTION dk_table_f() FROM PUBLIC;
       CREATE TRIGGER t BEFORE INSERT OR UPDATE ON dk_table_seats
         FOR EACH ROW EXECUTE FUNCTION dk_table_f();`,
      `CREATE FUNCTION dk_table_g() RETURNS trigger LANGUAGE plpgsql AS $body$
         BEGIN -- never drop a row
           IF NEW.created_at IS NULL THEN RAISE EXCEPTION 'Cannot alter, drop or create this'; END IF;
           RETURN NEW; END $body$`,
    ]) {
      expect(problemsFor(sql)).toEqual([]);
    }
    expect(problemsFor('CREATE TABLE dk_table_map_x ()', 'table-map')).toEqual([]);

    // Names of other docks, wherever they are written.
    for (const [sql, name, dock] of [
      ['ALTER TABLE public.DK_OTHER_a ADD COLUMN b int', 'dk_other_a'],
      ['GRANT SELECT ON "dk_other_b" TO flicker_app', 'dk_other_b'],
      [`SELECT app.protect('dk_other_c')`, 'dk_other_c'],
      [`SELECT app.forget_with_customer('dk_other_g', 'note')`, 'dk_other_g'],
      ['UPDATE dk_table_a SET b = (SELECT max(b) FROM dk_other_d)', 'dk_other_d'],
      [
        `CREATE FUNCTION dk_table_f() RETURNS void LANGUAGE sql AS $$ TABLE dk_other_e $$`,
        'dk_other_e',
      ],
      ['-- note\rDROP TABLE dk_other_f;', 'dk_other_f'],
      // The longer dock name wins, though this also starts with dk_table_.
      ['ALTER TABLE dk_table_map_x ADD COLUMN b int', 'dk_table_map_x'],
      ['ALTER TABLE dk_table_x ADD COLUMN b int', 'dk_table_x', 'table-map'],
    ]) {
      expect(problemsFor(sql, dock)).toContain(
        `docks/${dock ?? 'table'}/db/migrations/0050_x.sql: names "${name}", which is not this dock's table (Rule 2)`,
      );
    }

    // Everything else is refused, whether or not it names a table.
    for (const sql of [
      'DO $$ BEGIN GRANT SELECT ON ALL TABLES IN SCHEMA public TO flicker_app; END $$',
      'GRANT SELECT ON ALL TABLES IN SCHEMA public TO flicker_app',
      'GRANT SELECT ON outlets TO flicker_app; -- ON dk_table_a TO x',
      'GRANT SELECT ON dk_table_a, outlets TO flicker_app',
      'GRANT flicker_owner TO flicker_app',
      'ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO flicker_app',
      'ALTER TABLE outlets DISABLE ROW LEVEL SECURITY',
      'CREATE INDEX dk_table_i ON outlets (id)',
      'CREATE TRIGGER t AFTER INSERT ON outlets FOR EACH ROW WHEN (a ON dk_table_a ) EXECUTE FUNCTION f()',
      'CREATE TABLE orders ()',
      'UPDATE outlets SET name = 1',
      'DROP OWNED BY flicker_owner',
      'DROP TABLE dk_table_a',
      `SELECT app.forget_with_customer('outlets', 'name')`,
      `SELECT app.forget_with_customer('dk_table_a', 'note'), set_config('a', 'b', false)`,
      `SELECT app.protect('dk_table_a'), set_config('a', 'b', false)`,
      `CREATE FUNCTION dk_table_f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN EXECUTE a; END $$`,
      ...[
        'GRANT SELECT ON dk_table_a TO PUBLIC',
        'revoke all ON dk_table_a FROM flicker_app',
        'Alter TABLE dk_table_a DISABLE ROW LEVEL SECURITY',
        'IF a THEN DROP/**/TABLE dk_table_a; END IF',
        'CREATE TEMP TABLE x ()',
      ].map(
        (inside) =>
          `CREATE FUNCTION dk_table_f() RETURNS void LANGUAGE plpgsql AS $a$ BEGIN ${inside}; END $a$`,
      ),
      // Escaped or split over two lines, the word would not be found.
      `CREATE FUNCTION dk_table_f() RETURNS void LANGUAGE sql AS E'\\x64rop TABLE dk_table_a'`,
      `CREATE FUNCTION dk_table_f() RETURNS void LANGUAGE sql AS 'DR'\n'OP TABLE dk_table_a'`,
      `CREATE FUNCTION dk_table_f() RETURNS int LANGUAGE sql SECURITY /**/ DEFINER AS 'SELECT 1'`,
      `UPDATE dk_table_a SET b = (SELECT 1 FROM U&"\\0064k_other_x")`,
    ]) {
      expect(problemsFor(sql), sql).toHaveLength(1);
    }
  });

  test('refuses a stylesheet that reaches another dock', () => {
    const root = mkdtempSync(join(tmpdir(), 'lint-css-'));
    tempDirs.push(root);
    makeValidDock(root, 'peer', 1);
    const own = makeValidDock(root, 'own', 2);
    mkdirSync(join(own, 'ui'));
    const css = (text) => writeFileSync(join(own, 'ui', 'style.css'), text);

    css(`/* @import '../../peer/ui/a.css'; */
      @import 'tailwindcss';
      @import "@flicker/ui/theme.css";
      @import url(./other.css);
      @source '../api';
      .a { background: url(data:image/png;base64,AA/../..), url('/logo.svg') } .b::after { content: '/*' }`);
    expect(lintDocks(root).problems).toEqual([]);

    css(`.b::after { content: '/*' }
      @import '../../peer/ui/a.css';
      @IMPORT/**/"../../peer/ui/b.css" layer(x);
      @import url(../../peer/ui/c.css);
      @import url( "../../peer/ui/d.css" );
      @import '@flicker/dock-peer/e.css';
      @source '../../peer/ui';
      .c { composes: x from '../../peer/ui/f.css'; background: url(x/../../../peer/g.png) }
      @import '../../../packages/ui/src/theme.css';
      @import '/docks/peer/ui/h.css';`);
    const { problems } = lintDocks(root);
    for (const needle of [
      '../../peer/ui/a.css',
      '../../peer/ui/b.css',
      '../../peer/ui/c.css',
      '../../peer/ui/d.css',
      '@flicker/dock-peer/e.css',
      '../../peer/ui"',
      '../../peer/ui/f.css',
      './x/../../../peer/g.png',
      '../../../packages/ui/src/theme.css',
      '/docks/peer/ui/h.css',
    ]) {
      expect(
        problems.some((p) => p.startsWith('docks/own/ui/style.css: ') && p.includes(needle)),
        `missing: ${needle}`,
      ).toBe(true);
    }
    expect(problems).toHaveLength(10);
  });
});
