import { useDevice, type DockDevice } from '@flicker/dock-sdk/ui';
import { useEffect, useState } from 'react';
import type { Bill } from './model';
import { billedLines, type Billed, type KnownLines, type News } from './shown';

/**
 * What the server told this device about bills, kept for when the internet goes: the bills it just
 * made or changed, and which lines of the open orders are billed. Bills saved without internet are
 * the device's own records and not here.
 */

const NEWS = 'news';
const MAX_NEWS = 50;
const LINES = 'billed-lines';
const MAX_ORDERS_KEPT = 500;

const listeners = new Set<() => void>();

/** Keeps bills from the answer to a change. The change is saved already, so this never fails. */
export async function keepBills(device: DockDevice | undefined, bills: readonly Bill[]) {
  if (!device || bills.length === 0) return;
  const at = Date.now();
  const ids = new Set(bills.map((b) => b.billId));
  await device
    .change<readonly News[]>(NEWS, (now = []) =>
      [...now.filter((n) => !ids.has(n.bill.billId)), ...bills.map((bill) => ({ at, bill }))].slice(
        -MAX_NEWS,
      ),
    )
    .catch(() => undefined);
  for (const tell of listeners) tell();
}

const readNews = (device: DockDevice) =>
  device.change<readonly News[]>(NEWS, (now) => now ?? []).catch((): readonly News[] => []);

const NONE: readonly News[] = [];

/** Undefined while reading. */
export function useNews(): readonly News[] | undefined {
  const device = useDevice();
  const [news, setNews] = useState<readonly News[]>();
  useEffect(() => {
    if (!device) return undefined;
    let gone = false;
    const read = () => void readNews(device).then((all) => !gone && setNews(all));
    read();
    listeners.add(read);
    return () => {
      gone = true;
      listeners.delete(read);
    };
  }, [device]);
  return device ? news : NONE;
}

type Lines = Readonly<Record<string, KnownLines>>;

export const byOrder = (
  orderIds: readonly string[],
  at: number,
  lines: readonly Billed[],
): Map<string, KnownLines> =>
  new Map(orderIds.map((id) => [id, { at, lines: lines.filter((l) => l.orderId === id) }]));

export async function keepLines(device: DockDevice, answer: ReadonlyMap<string, KnownLines>) {
  await device.change<Lines>(LINES, (now = {}) => {
    const newer = [...answer].filter(([id, { at }]) => at >= (now[id]?.at ?? 0));
    const all = Object.entries({ ...now, ...Object.fromEntries(newer) });
    return Object.fromEntries(all.sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_ORDERS_KEPT));
  });
}

export const readLines = async (device: DockDevice): Promise<ReadonlyMap<string, KnownLines>> =>
  new Map(Object.entries(await device.change<Lines>(LINES, (now) => now ?? {})));

/**
 * The billed lines of these orders as the disk has them now, also from another tab. With `known`,
 * the server was just asked and only what it cannot know yet is added.
 */
export async function readBilled(
  device: DockDevice,
  orderIds: readonly string[],
  known?: ReadonlyMap<string, KnownLines>,
): Promise<Map<string, Billed>> {
  const [kept, news, records] = await Promise.all([
    known ?? readLines(device),
    readNews(device),
    device.records(),
  ]);
  return billedLines(orderIds, { known: kept, news, records });
}
