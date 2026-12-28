import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { lintDocks } from '../manifest-lint/lint.mjs';
import { createDock } from './create.mjs';

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

function makeRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'create-dock-'));
  tempDirs.push(dir);
  return dir;
}

describe('create-dock', () => {
  test('generates a complete dock that passes manifest-lint and escapes JSX title', () => {
    const root = makeRoot();
    const dockDir = createDock({
      rootDir: root,
      id: 'table-notes',
      number: '42',
      name: 'Table "Notes"',
    });
    for (const file of [
      'package.json',
      'tsconfig.json',
      'tsconfig.ui.json',
      'manifest.ts',
      'db/migrations/.gitkeep',
      'api/index.ts',
      'ui/index.tsx',
      'tests/dock.test.ts',
      'tests/isolation.ts',
      'README.md',
    ]) {
      expect(existsSync(join(dockDir, file))).toBe(true);
    }
    expect(readFileSync(join(dockDir, 'ui/index.tsx'), 'utf8')).toContain(
      'title={"Table \\"Notes\\""}',
    );
    expect(lintDocks(root).problems).toEqual([]);
  });

  test('rejects invalid args, reserved id, duplicate numbers, and existing directories', () => {
    const root = makeRoot();
    expect(() => createDock({ rootDir: root, id: 'a', number: '1', name: 'Food & Drink' })).toThrow(
      'must not contain &, <, or >',
    );
    expect(() => createDock({ rootDir: root, id: 'a', number: '1', name: 'Bad < Name' })).toThrow(
      'must not contain &, <, or >',
    );
    expect(() => createDock({ rootDir: root, id: 'a', number: '1', name: 'Line\nBreak' })).toThrow(
      'control characters',
    );
    expect(() => createDock({ rootDir: root, id: 'switches', number: '1', name: 'Ok' })).toThrow(
      'reserved',
    );
    expect(() => createDock({ rootDir: root, id: 'Bad_Id', number: '1', name: 'Ok' })).toThrow(
      'lowercase slug',
    );
    expect(() => createDock({ rootDir: root, id: 'ok', number: '0', name: 'Ok' })).toThrow(
      'positive integer',
    );
    expect(() =>
      createDock({ rootDir: root, id: 'ok', number: '999999999999999999999', name: 'Ok' }),
    ).toThrow('positive integer');
    expect(() => createDock({ rootDir: root, id: 'ok', number: 'abc', name: 'Ok' })).toThrow(
      'positive integer',
    );
    createDock({ rootDir: root, id: 'ok', number: '1', name: 'Ok' });
    expect(() => createDock({ rootDir: root, id: 'ok', number: '2', name: 'Dup' })).toThrow(
      'already exists',
    );
    expect(() => createDock({ rootDir: root, id: 'other', number: '1', name: 'DupNum' })).toThrow(
      'already used by docks/ok',
    );
  });
});
