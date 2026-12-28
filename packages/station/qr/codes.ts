import { fromBase45, toBase45 } from './base45';

/** sealed: from a device of the restaurant. request: from a diner's phone, which has no key. */
export type Content = 'sealed' | 'request';
const LETTERS: Readonly<Record<Content, string>> = { sealed: 'S', request: 'R' };

/** One code then has 69 by 69 squares at most, which cheap cameras still read from a phone screen. */
const BYTES_PER_CODE = 300;
export const MAX_CODES = 40;
/** Half-scanned sets that are remembered, for when someone starts again or two phones are shown. */
const MAX_SETS = 4;

// FQ1, what it holds, the set, this code's number, how many there are, the data.
const CODE_RE = /^FQ1([SR]):([0-9A-F]{12}):(\d{1,2})\/(\d{1,2}):([0-9A-Z $%*+\-./:]+)$/;

async function nameOf(letter: string, bytes: Uint8Array): Promise<string> {
  const all = new Uint8Array(bytes.length + 1);
  all[0] = letter.charCodeAt(0);
  all.set(bytes, 1);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  const hex = Array.from(hash.subarray(0, 6), (b) => b.toString(16).padStart(2, '0'));
  return hex.join('').toUpperCase();
}

/** The texts to show as QR codes, in any order. Undefined when there would be too many. */
export async function toCodes(
  content: Content,
  bytes: Uint8Array,
): Promise<readonly string[] | undefined> {
  const count = Math.max(1, Math.ceil(bytes.length / BYTES_PER_CODE));
  if (count > MAX_CODES) return undefined;
  const letter = LETTERS[content];
  const set = await nameOf(letter, bytes);
  const each = Math.ceil(bytes.length / count);
  return Array.from({ length: count }, (_, n) => {
    const part = toBase45(bytes.subarray(n * each, (n + 1) * each));
    return `FQ1${letter}:${set}:${n + 1}/${count}:${part}`;
  });
}

export interface Scanned {
  readonly content: Content;
  readonly bytes: Uint8Array;
}
export type ScanStep =
  /** Not one of ours, such as a payment code. */
  | { readonly state: 'other' }
  /** `have` are the numbers scanned so far, from 1. */
  | { readonly state: 'part'; readonly have: readonly number[]; readonly of: number }
  /** All were there and did not fit together. Start again. */
  | { readonly state: 'broken' }
  | { readonly state: 'done'; readonly scanned: Scanned };

/** Puts codes back together. Give it every text the camera sees, in any order, as often as it likes. */
export function createCollector() {
  const sets = new Map<string, Map<number, Uint8Array>>();

  return async function add(text: string): Promise<ScanStep> {
    const [, letter = '', set = '', nth = '', count = '', data = ''] = CODE_RE.exec(text) ?? [];
    const n = Number(nth);
    const of = Number(count);
    const part = fromBase45(data);
    if (part === undefined || part.length === 0 || n < 1 || n > of || of > MAX_CODES) {
      return { state: 'other' };
    }
    const key = `${letter}${set}/${of}`;
    const parts = sets.get(key) ?? new Map<number, Uint8Array>();
    parts.set(n, part);
    // The set seen last goes to the end, so the one left longest is forgotten first.
    sets.delete(key);
    sets.set(key, parts);
    for (const old of sets.keys()) {
      if (sets.size <= MAX_SETS) break;
      sets.delete(old);
    }
    if (parts.size < of) {
      return { state: 'part', have: [...parts.keys()].sort((a, b) => a - b), of };
    }
    sets.delete(key);
    const all = [...parts].sort(([a], [b]) => a - b).flatMap(([, bytes]) => [...bytes]);
    const bytes = Uint8Array.from(all);
    if ((await nameOf(letter, bytes)) !== set) return { state: 'broken' };
    return {
      state: 'done',
      scanned: { content: letter === LETTERS.sealed ? 'sealed' : 'request', bytes },
    };
  };
}
