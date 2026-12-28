import type { DockUi } from '@flicker/dock-sdk/ui';

// Found by path, so a new dock needs no change in the app. Only the small `dock.ts` of each is
// read at start; its screens are separate files, fetched when first opened.
const found = import.meta.glob<DockUi>('../../../docks/*/ui/dock.ts', {
  eager: true,
  import: 'default',
});

export const dockUis: readonly DockUi[] = Object.values(found);
