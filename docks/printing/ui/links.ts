import { useMemo, useSyncExternalStore } from 'react';
import type { Reach } from './model';

/**
 * Which printers this browser prints on. It belongs to the browser and not to a person: a cable stays
 * where it is when someone else signs in. Nothing secret is in it.
 */
export interface Link {
  readonly reach: Reach;
  /** How to find it again among what the browser may use. */
  readonly usb?: { readonly vendorId: number; readonly productId: number; readonly serial: string };
  readonly bluetoothId?: string;
}
export type Links = Readonly<Record<string, Link>>;

const KEY = 'flicker.printing.links';
const CHANGED = 'flicker-printing-links';

const read = () => {
  try {
    return localStorage.getItem(KEY) ?? '{}';
  } catch {
    return '{}';
  }
};
export function parseLinks(text: string): Links {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Links) : {};
  } catch {
    return {};
  }
}
export const readLinks = (): Links => parseLinks(read());

export function setLink(printerId: string, link: Link | undefined): void {
  const links = Object.entries(readLinks()).filter(([id]) => id !== printerId);
  if (link) links.push([printerId, link]);
  localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(links)));
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(changed: () => void) {
  window.addEventListener(CHANGED, changed);
  window.addEventListener('storage', changed);
  return () => {
    window.removeEventListener(CHANGED, changed);
    window.removeEventListener('storage', changed);
  };
}
export function useLinks(): Links {
  const text = useSyncExternalStore(subscribe, read);
  return useMemo(() => parseLinks(text), [text]);
}
