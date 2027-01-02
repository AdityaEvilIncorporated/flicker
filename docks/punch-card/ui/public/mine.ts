/**
 * The cards this phone has opened, one for each restaurant, so that the page at the table can show
 * the guest their own. Only on the phone. Where it refuses storage, the guest still has the address.
 */
export interface Kept {
  /** The restaurant's code and the card's, as in the address. */
  readonly place: string;
  readonly card: string;
}

const KEY = 'flicker.cards';
const BACK = 'flicker.card-from';

function read(): Record<string, Kept> {
  try {
    return (JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Record<string, Kept>) ?? {};
  } catch {
    return {};
  }
}
function write(cards: Record<string, Kept>) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(cards));
  } catch {
    // Nothing is lost but the short way.
  }
}

/** `restaurant` is the mark that the server gives with every answer about a card. */
export const cardAt = (restaurant: string): Kept | undefined => read()[restaurant];
export const keepCard = (restaurant: string, kept: Kept) =>
  write({ ...read(), [restaurant]: kept });
/** The card with this code opens no more. */
export const forgetCard = (card: string) =>
  write(Object.fromEntries(Object.entries(read()).filter(([, kept]) => kept.card !== card)));

export const addressOf = ({ place, card }: Kept) => `#/d/punch-card/card/${place}/${card}`;
export const pathOf = ({ place, card }: Kept) =>
  `/api/public/${encodeURIComponent(place)}/docks/punch-card/cards/${encodeURIComponent(card)}`;

/** The page at the table that led to the card, for the way back. */
export function leaveFor(kept: Kept) {
  try {
    window.sessionStorage.setItem(BACK, window.location.hash);
  } catch {
    // The phone's own way back is still there.
  }
  window.location.hash = addressOf(kept);
}
export function cameFrom(): string | undefined {
  try {
    return window.sessionStorage.getItem(BACK) ?? undefined;
  } catch {
    return undefined;
  }
}
