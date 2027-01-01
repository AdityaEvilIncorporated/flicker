import type { ComponentType } from 'react';
import type { LockedProps } from './locked';

// Runs in the browser. Nothing here may import server code.

/** The roles of `@flicker/station/staff`. A test keeps the two lists equal. */
export const ROLES = ['owner', 'manager', 'cashier', 'waiter', 'kitchen'] as const;
export type Role = (typeof ROLES)[number];

export type DockState =
  'on' | 'read_only' | 'off' | 'stopped' | 'unapproved' | 'missing_dependency';

/** One dock, as `GET /api/docks/switches` answers it. */
export interface DockSwitch {
  /** Switched on by the restaurant, whether or not it can work now. */
  readonly enabled?: boolean;
  readonly dockId: string;
  readonly name: string;
  readonly state: DockState;
  readonly missingDocks: readonly string[];
}

export interface ScreenProps {
  /** False while the dock is off, stopped or read-only: show the records, begin nothing new. */
  readonly canChange: boolean;
  /**
   * Also true while the dock is read-only: offer what brings something open to its end, which are
   * the dock's `whenReadOnly.finishes`.
   */
  readonly canFinish: boolean;
  /** What follows the screen's path in the address, such as a record id. Often empty. */
  readonly rest: string;
}

export interface PartProps {
  /** Given by the screen that holds the part, such as `{ tableId }`. */
  readonly context: Readonly<Record<string, string>>;
  /** False while its dock is read-only: a part still shows what is open, and begins nothing. */
  readonly canChange: boolean;
  /**
   * Hands something to the page that holds the part, such as an offer for its bill. Missing where the
   * page takes nothing. What is handed over is checked by the page and its server, not by the part.
   */
  readonly onPick?: (picked: unknown) => void;
}

type Lazy<Props> = () => Promise<{ default: ComponentType<Props> }>;

export interface DockScreen {
  /** Lowercase words and dashes, without slashes. Unique in the dock. */
  readonly path: string;
  readonly title: string;
  /**
   * The heading it stands under on the home screen, else "Today". `setup` is not on the home screen:
   * what is set once stands in Settings.
   */
  readonly group?: 'guests' | 'money' | 'team' | 'stock' | 'setup';
  /** Two or three words beside the title on the home screen, where the title alone is not enough. */
  readonly hint?: string;
  /** Instead of `hint`: how it stands now, such as "None today". Shows text, or nothing. */
  readonly now?: Lazy<object>;
  /** Who sees the entry. It only hides: the dock's routes check rights with `requirePermission`. */
  readonly roles: readonly Role[];
  /**
   * Also in the bottom bar. There is room for three such screens. `last`: only when the others leave
   * room, and always in the sidebar of a wide screen.
   */
  readonly nav?: boolean | 'last';
  /**
   * It changes what all outlets share, so a manager who belongs to one does not see it.
   * `partly`: some of it is of one outlet, such as its code, so an owner still chooses one.
   */
  readonly allOutlets?: boolean | 'partly';
  /**
   * An owner can see all outlets here together, and not only the one they chose. `itself`: its pages
   * say which outlet they are about, so the app asks nothing.
   */
  readonly acrossOutlets?: boolean | 'itself';
  /** Only for beginning something, such as a new order: left out of the menu while read-only. */
  readonly onlyNew?: boolean;
  /** The letter that opens it from the keyboard, of those in the bar. `packages/ui/README.md` lists them. */
  readonly shortcut?: string;
  /** These roles start here instead of on the home screen. */
  readonly landsFor?: readonly Role[];
  /** These roles come to it only by a link, such as one bill from its table: it is in no menu. */
  readonly byLink?: readonly Role[];
  /** What is seen while it loads. A list, when left out. Kept by the pages inside a pad. */
  readonly shape?: 'tables' | 'menu' | 'tickets';
  readonly load: Lazy<ScreenProps>;
}

/** A small piece shown inside a screen that another dock, or the app, owns. */
export interface DockPart {
  /** The place, such as `home.needs` or `table.card`. */
  readonly slot: string;
  readonly roles: readonly Role[];
  readonly load: Lazy<PartProps>;
}

/** What a dock puts in the staff app: the default export of `docks/<id>/ui/dock.ts`. */
export interface DockUi {
  /** The id in the manifest. */
  readonly id: string;
  readonly screens: readonly DockScreen[];
  readonly parts?: readonly DockPart[];
  /**
   * What a device marked as a kitchen screen shows while it is locked, from the dock's locked routes.
   * `path` is the screen that opens once someone has entered their PIN.
   */
  readonly locked?: { readonly path: string; readonly load: Lazy<LockedProps> };
  /**
   * A line above the names on any locked device, from the dock's device routes. Nobody is signed in, so
   * only `callServer` with `/api/locked/device/<id>` works in it.
   */
  readonly atPin?: Lazy<AtPinProps>;
}

export interface AtPinProps {
  /** The line stands above the board of a locked kitchen screen, not above the names. */
  readonly onBoard: boolean;
}

/** What a dock puts in the diner app: the default export of `docks/<id>/ui/diner.ts`. */
export interface DinerUi {
  readonly id: string;
  readonly screens: readonly { readonly path: string; readonly load: Lazy<ScreenProps> }[];
  /** Small pieces for a page that another dock owns, such as `menu.table`. */
  readonly parts?: readonly { readonly slot: string; readonly load: Lazy<PartProps> }[];
}

export const defineDockUi = (ui: DockUi): DockUi => ui;
export const defineDinerUi = (ui: DinerUi): DinerUi => ui;
