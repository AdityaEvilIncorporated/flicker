import type { DinerUi, DockUi } from '@flicker/dock-sdk/ui';
import { expect, test } from 'vitest';

const found = import.meta.glob<DockUi | DinerUi>('../../../docks/*/ui/{dock,diner}.{ts,tsx}', {
  eager: true,
  import: 'default',
});

/** A wrong id would hide the dock's screens without any error. The lint ties the folder to the manifest. */
test('every dock names its screens with its own id and plain paths', () => {
  expect(Object.keys(found).length).toBeGreaterThan(0);
  for (const [file, ui] of Object.entries(found)) {
    expect(ui.id, file).toBe(/docks\/([^/]+)\/ui\//.exec(file)?.[1]);
    const paths = ui.screens.map((s) => s.path);
    expect(new Set(paths).size, file).toBe(paths.length);
    for (const path of paths) expect(path, file).toMatch(/^[a-z0-9-]*$/);
  }
});
