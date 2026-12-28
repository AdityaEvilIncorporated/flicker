import type { DinerUi } from '@flicker/dock-sdk/ui';

// The diner side of each dock, found by path like in the staff app.
const found = import.meta.glob<DinerUi>('../../../docks/*/ui/diner.ts', {
  eager: true,
  import: 'default',
});

export const dinerUis: readonly DinerUi[] = Object.values(found);
