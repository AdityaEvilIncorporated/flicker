import { defineDockUi } from '@flicker/dock-sdk/ui';
import { StickyNote } from 'lucide-react';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'hello',
  screens: [
    {
      path: 'notes',
      title: 'Notes',
      hint: 'Short notes for the team',
      icon: StickyNote,
      roles: ['owner', 'manager', 'cashier', 'waiter', 'kitchen'],
      nav: true,
      landsFor: ['kitchen'],
      load: () => import('./NotesScreen'),
    },
  ],
  parts: [{ slot: 'home.figures', roles: ['owner', 'manager'], load: () => import('./NoteCount') }],
});
