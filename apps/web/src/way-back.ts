import type { PageHead } from '@flicker/ui';

/**
 * Where the person is, and where they came from: a list such as Home, Set up or Settings, or a page
 * that opened this one, such as the table an order was taken at.
 */
export interface Trail {
  readonly hash: string;
  /** The screen, without what is open inside it. */
  readonly place: string;
  /** The list above this screen, or the page that opened it. Nothing above Home. */
  readonly up: string | undefined;
  /** The address the list led to. Undefined when the person came from another screen. */
  readonly entry: string | undefined;
  /** The page that opened this one. Kept until the person leaves both. */
  readonly caller?: Trail | undefined;
}

const HOME = '#/';
const HUBS = new Set([HOME, '#/setup', '#/settings']);

function placeOf(hash: string): string {
  const [address = ''] = hash.split('?');
  if (/^#?\/?$/.test(address)) return HOME;
  return /^#\/(?:d\/[^/]+\/[^/]+|settings\/[^/]+|customers)/.exec(address)?.[0] ?? address;
}

const featureOf = (place: string) =>
  /^#\/(?:d\/)?(records|customers|(?<=d\/)[^/]+)/.exec(place)?.[1];
/** Loops between two features are cut here. */
const DEEPEST = 5;
const depth = (trail: Trail): number => (trail.caller ? 1 + depth(trail.caller) : 0);

/** The hub that all of it began at. */
const hubOf = (trail: Trail | undefined): string =>
  trail?.caller ? hubOf(trail.caller) : (trail?.up ?? HOME);

/** `fresh`: from the bar, or to one of its own screens. That starts anew, whatever was open. */
export function follow(trail: Trail | undefined, hash: string, fresh = false): Trail {
  const place = placeOf(hash);
  if (place === HOME) return { hash, place, up: undefined, entry: undefined };
  // Back on the page that led here, by whichever way: it stands as it was.
  for (let c = trail?.caller; c; c = c.caller) if (c.hash === hash) return c;
  // The list itself is not part of what another page opened, unless that page opened the list.
  if (trail?.place === place && !(fresh && hash === place && trail.caller)) {
    const own = hash === place && trail.entry !== hash;
    if (own && trail.caller) return { ...trail, hash, up: hubOf(trail), caller: undefined };
    return { ...trail, hash };
  }
  const [feature, before] = [featureOf(place), trail && featureOf(trail.place)];
  if (trail && feature && before && !fresh) {
    const opened = feature !== before || hash === place;
    if (opened && depth(trail) < DEEPEST) {
      // Of a whole screen only the screen leads back there. A page inside it leads to the screen.
      if (hash === place) return { hash, place, up: trail.hash, entry: hash, caller: trail };
      return { hash, place, up: hubOf(trail), entry: undefined, caller: trail };
    }
    if (!opened && trail.caller) {
      return { ...trail, hash, place, up: hubOf(trail), entry: undefined };
    }
  }
  const from = trail?.place;
  if (HUBS.has(place)) {
    const up = place === '#/setup' && from === '#/settings' ? from : HOME;
    return { hash, place, up, entry: hash };
  }
  if (from !== undefined && HUBS.has(from)) return { hash, place, up: from, entry: hash };
  return { hash, place, up: hubOf(trail), entry: undefined };
}

/** Where the arrow leads: the list the person came from, or what the page itself says. */
export function wayBack({ hash, place, up, entry, caller }: Trail, head: PageHead | undefined) {
  const back = head?.back;
  if (typeof back === 'function') return back;
  if (up === undefined || hash === entry) return up;
  // Leaving this feature's page goes to the page that opened it, not to the feature's own list.
  if (
    caller &&
    entry === undefined &&
    (back === undefined || HUBS.has(back) || placeOf(back) === back)
  ) {
    return caller.hash;
  }
  return back ?? (hash === place ? up : place);
}

/** The screen the bar marks: an order taken at a table is still work on the floor. */
export const barPlace = (trail: Trail): string =>
  trail.caller && trail.entry === undefined ? barPlace(trail.caller) : trail.place;

const KEY = 'flicker.trail';

/** After a reload the arrow still leads to the same place. */
export function savedTrail(hash: string): Trail {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null') as Trail | null;
    if (kept?.hash === hash) return kept;
  } catch {
    // Kept nothing, or nothing readable.
  }
  return follow(undefined, hash);
}

export function saveTrail(trail: Trail): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(trail));
  } catch {
    // The arrow then leads Home after a reload.
  }
}
