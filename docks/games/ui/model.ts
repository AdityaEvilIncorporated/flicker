import type { BillView, MemberView, ShownGame, StreakView, WinView } from '../api/index';
import type { Every, Kind } from '../db/schema';

export type { BillView, Every, Kind, MemberView, ShownGame, StreakView, WinView };

export const PATH = '/api/docks/games';
export const PRIZES = '#/d/games/prizes';
export const SETUP = '#/d/games/setup';
export const guestHref = (memberId: string) => `${PRIZES}/${memberId}`;
/** What the address of a page for guests ends with. */
export const dinerPath = (page: 'card' | 'guest' | 'invite', place: string, code: string) =>
  `/#/d/games/${page}/${place}/${code}`;

/** Paper on the counter, with a line between rows. */
export const ROWS = 'panel-rows divide-y divide-outline-variant';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left';

export type BillRef =
  { readonly billId: string } | { readonly reference: string; readonly spentPaise: number };

export interface Scanned {
  readonly kind: 'card' | 'guest' | 'invite' | 'typed';
  readonly code: string;
}
/** One of our codes in a scanned address. Undefined for any other. */
export function readAddress(text: string): Scanned | undefined {
  const found = /\/d\/games\/(card|guest|invite)\/[^/\s]+\/([0-9a-z]{16})$/i.exec(text.trim());
  const [, kind, code] = found ?? [];
  if (kind === undefined || code === undefined) return undefined;
  return { kind: kind.toLowerCase() as Scanned['kind'], code: code.toLowerCase() };
}
/** The same code, typed from the guest's phone. */
export function readTyped(text: string): Scanned | undefined {
  const code = text.replaceAll(/[\s-]/g, '').toLowerCase();
  return /^[0-9a-hjkmnp-tv-z]{16}$/.test(code) ? { kind: 'typed', code } : undefined;
}

export const KIND_LIST = ['scratch', 'streak', 'referral'] as const;
export const KIND_NAMES: Readonly<Record<Kind, string>> = {
  scratch: 'Scratch cards',
  streak: 'Visit streak',
  referral: 'Bring a friend',
};
export const nameOf = (guest: { readonly name: string | null; readonly deleted: boolean }) =>
  guest.deleted ? 'Deleted guest' : (guest.name ?? 'Guest without a name');
