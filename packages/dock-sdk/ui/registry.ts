import type { DinerUi, DockPart, DockScreen, DockState, DockSwitch, DockUi, Role } from './types';

/** How many dock screens fit in the bottom bar next to the app's own entries. */
export const NAV_DOCK_SCREENS = 3;

export interface Entry {
  readonly dock: DockSwitch;
  readonly screen: DockScreen;
  readonly href: string;
}

export const screenHref = (dockId: string, path: string) => `#/d/${dockId}/${path}`;

/** What a manager who belongs to one outlet sees: nothing that the other outlets share. */
export const forOneOutlet = (uis: readonly DockUi[]): readonly DockUi[] =>
  uis.map((ui) => ({ ...ui, screens: ui.screens.filter((s) => s.allOutlets === undefined) }));

/** Reads `#/d/<dock>/<screen>/<rest>`. */
export function parseHref(
  hash: string,
): { dockId: string; path: string; rest: string } | undefined {
  const match = /^#\/d\/([a-z0-9-]+)\/([a-z0-9-]*)(?:\/(.*))?$/.exec(hash);
  if (!match) return undefined;
  const [, dockId = '', path = '', rest = ''] = match;
  return { dockId, path, rest };
}

function entries(
  uis: readonly DockUi[],
  switches: readonly DockSwitch[],
  role: Role,
  wanted: (dock: DockSwitch) => boolean,
): Entry[] {
  // The switches give the order, which is the server's and so the same on every device.
  return switches
    .filter(wanted)
    .flatMap((dock) =>
      (uis.find((ui) => ui.id === dock.dockId)?.screens ?? [])
        .filter((screen) => screen.roles.includes(role))
        .map((screen) => ({ dock, screen, href: screenHref(dock.dockId, screen.path) })),
    );
}

/** These work, or say why they take nothing new. */
const IN_MENU: readonly DockState[] = ['on', 'read_only', 'stopped'];

const allEntries = (uis: readonly DockUi[], switches: readonly DockSwitch[], role: Role): Entry[] =>
  entries(uis, switches, role, (d) => IN_MENU.includes(d.state));

const startsHere = ({ screen }: Entry, role: Role) => screen.landsFor?.includes(role) === true;

/** A stopped or read-only dock stays in the menu, so that it can say why it takes nothing new. */
export const menuEntries = (
  uis: readonly DockUi[],
  switches: readonly DockSwitch[],
  role: Role,
): Entry[] =>
  allEntries(uis, switches, role)
    .filter(
      ({ dock, screen }) =>
        !(screen.onlyNew && dock.state === 'read_only') && !screen.byLink?.includes(role),
    )
    // What this role starts on comes first, on the home screen and in the bar.
    .sort((a, b) => Number(startsHere(b, role)) - Number(startsHere(a, role)));

/**
 * Only these are shown the past records of a dock that is switched off. This hides screens and
 * guards nothing: the dock's own routes decide who may read.
 */
const SEES_PAST: readonly Role[] = ['owner', 'manager'];

/** Left out of the menu, but their past records can still be read. */
export const pastEntries = (
  uis: readonly DockUi[],
  switches: readonly DockSwitch[],
  role: Role,
): Entry[] =>
  SEES_PAST.includes(role)
    ? entries(uis, switches, role, (d) => d.state === 'off' || d.state === 'missing_dependency')
    : [];

/** The entries for the bar. With `wideOnly` there is room only in the sidebar of a wide screen. */
export function navEntries(all: readonly Entry[]): (Entry & { readonly wideOnly: boolean })[] {
  const first = all.filter((e) => e.screen.nav === true);
  const last = all.filter((e) => e.screen.nav === 'last');
  const room = NAV_DOCK_SCREENS - first.length;
  return [
    ...first.map((e, i) => ({ ...e, wideOnly: i >= NAV_DOCK_SCREENS })),
    ...last.map((e, i) => ({ ...e, wideOnly: i >= room })),
  ];
}

/** In these a dock can bring what is open to its end. */
const FINISHES: readonly DockState[] = ['on', 'read_only'];
export const canFinish = (dock: DockSwitch): boolean => FINISHES.includes(dock.state);

/** Where this role starts, or undefined for the home screen. */
export const landing = (all: readonly Entry[], role: Role): Entry | undefined =>
  all.find((e) => canFinish(e.dock) && e.screen.landsFor?.includes(role));

export type Found =
  | { readonly kind: 'screen'; readonly entry: Entry; readonly rest: string }
  | { readonly kind: 'none' };

/** The screen an address names, if this role may see it. An unapproved dock has no screens. */
export function findScreen(
  uis: readonly DockUi[],
  switches: readonly DockSwitch[],
  role: Role,
  hash: string,
): Found {
  const at = parseHref(hash);
  const entry =
    at &&
    // Also what the menu leaves out: whoever is on it when it becomes read-only is told so there.
    [...allEntries(uis, switches, role), ...pastEntries(uis, switches, role)].find(
      (e) => e.dock.dockId === at.dockId && e.screen.path === at.path,
    );
  return entry ? { kind: 'screen', entry, rest: at?.rest ?? '' } : { kind: 'none' };
}

/** What to say above a dock that cannot take new work, or undefined when it can. */
export function dockNotice(
  dock: DockSwitch,
  all: readonly DockSwitch[],
  role: Role,
): string | undefined {
  const readOnly = 'You can still look at past records.';
  switch (dock.state) {
    case 'on':
      return undefined;
    case 'read_only':
      return `${dock.name} is read-only for now. You can finish what is open.${role === 'owner' ? '' : ' Ask the owner about the rest.'}`;
    case 'stopped':
      return `${dock.name} is stopped for now. Nothing new can be saved. ${readOnly}`;
    case 'missing_dependency': {
      const needed = dock.missingDocks.map(
        (id) => all.find((d) => d.dockId === id)?.name ?? 'another feature',
      );
      return `${dock.name} needs ${needed.join(' and ') || 'another feature'} to be switched on. ${readOnly}`;
    }
    default:
      return `${dock.name} is switched off. ${readOnly}`;
  }
}

/** The parts for one place, from the docks that work or can finish what is open. */
export function slotParts(
  uis: readonly DockUi[],
  switches: readonly DockSwitch[],
  role: Role,
  slot: string,
): { dockId: string; part: DockPart; canChange: boolean }[] {
  return switches
    .filter(canFinish)
    .flatMap((d) =>
      (uis.find((ui) => ui.id === d.dockId)?.parts ?? [])
        .filter((part) => part.slot === slot && part.roles.includes(role))
        .map((part) => ({ dockId: d.dockId, part, canChange: d.state === 'on' })),
    );
}

/** A diner can open only what takes new work: there are no past records to show them. */
export function findDinerScreen(
  uis: readonly DinerUi[],
  openDocks: readonly string[],
  hash: string,
) {
  const at = parseHref(hash);
  if (!at || !openDocks.includes(at.dockId)) return undefined;
  const screen = uis.find((ui) => ui.id === at.dockId)?.screens.find((s) => s.path === at.path);
  return screen && { dockId: at.dockId, screen, rest: at.rest };
}
