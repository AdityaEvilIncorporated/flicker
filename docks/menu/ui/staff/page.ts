import type { Menu } from './model';

export interface PageProps {
  menu: Menu;
  reload: () => void;
  /** False while Menu is off or stopped: show, offer no changes. */
  canChange: boolean;
}
