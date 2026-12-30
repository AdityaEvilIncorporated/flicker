import type { PageHead } from '@flicker/ui';

/** Where the person is, and which list they came from: Home, Set up or Settings. */
export interface Trail {
  readonly hash: string;
  /** The screen, without what is open inside it. */
  readonly place: string;
  /** The list above this screen. Nothing above Home. */
  readonly up: string | undefined;
  /** The address the list led to. Undefined when the person came from another screen. */
  readonly entry: string | undefined;
}

const HOME = '#/';
const HUBS = new Set([HOME, '#/setup', '#/settings']);

function placeOf(hash: string): string {
  const [address = ''] = hash.split('?');
  if (/^#?\/?$/.test(address)) return HOME;
  return /^#\/(?:d\/[^/]+\/[^/]+|settings\/[^/]+|customers)/.exec(address)?.[0] ?? address;
}

export function follow(trail: Trail | undefined, hash: string): Trail {
  const place = placeOf(hash);
  if (place === HOME) return { hash, place, up: undefined, entry: undefined };
  if (trail?.place === place) return { ...trail, hash };
  const from = trail?.place;
  if (HUBS.has(place)) {
    const up = place === '#/setup' && from === '#/settings' ? from : HOME;
    return { hash, place, up, entry: hash };
  }
  if (from !== undefined && HUBS.has(from)) return { hash, place, up: from, entry: hash };
  return { hash, place, up: trail?.up ?? HOME, entry: undefined };
}

/** Where the arrow leads: the list the person came from, or what the page itself says. */
export function wayBack({ hash, place, up, entry }: Trail, head: PageHead | undefined) {
  if (typeof head?.back === 'function') return head.back;
  if (up === undefined || hash === entry) return up;
  return head?.back ?? (hash === place ? up : undefined);
}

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
