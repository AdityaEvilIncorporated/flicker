import {
  callServer,
  isNoAnswer,
  useDevice,
  useDeviceRecords,
  useKept,
  useOnline,
  useOpenRecords,
  useServer,
  useSignedIn,
  type DeviceRecord,
  type DockDevice,
} from '@flicker/dock-sdk/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ANSWER_MS } from './common';
import { byOrder, keepLines, readLines, useNews } from './kept';
import { BILLING_PATH, NEWEST_PATH, today, type Bill } from './model';
import { askMine, readMine, type Mine } from './numbers';
import { billedLines, withDevice, type Billed, type KnownLines } from './shown';

interface Listed {
  bills: Bill[];
  next: string | null;
}

/** Asks again once the server took something that the answer on the screen cannot have yet. */
function useCatchUp(
  records: readonly DeviceRecord[] | undefined,
  loadedAt: number | undefined,
  reload: (options: { background: boolean }) => void,
) {
  const sentAt = Math.max(0, ...(records ?? []).map((r) => r.sentAt ?? 0));
  const behind = sentAt > 0 && loadedAt !== undefined && sentAt >= loadedAt;
  useEffect(() => {
    if (behind) reload({ background: true });
  }, [behind, sentAt, reload]);
}

/** The bills of one day, with those that are only on this device. Today's work without internet. */
export function useBills(day: string) {
  const isToday = day === today();
  const path = isToday ? NEWEST_PATH : `${BILLING_PATH}/bills?day=${day}&limit=200`;
  const { data, error, loadedAt, reload } = useServer<Listed>(path, {
    live: true,
    liveEveryMs: 5_000,
    keep: isToday,
  });
  const records = useDeviceRecords();
  const open = useOpenRecords();
  const news = useNews();
  useCatchUp(records, loadedAt, reload);
  const bills = useMemo(() => {
    if (!records || !news) return undefined;
    const from = data ? loadedAt : 0;
    const all = withDevice(data?.bills ?? [], { loadedAt: from, news, records, open });
    const shown = all.filter((b) => b.day === day);
    return !data && (shown.length === 0 || !error) ? undefined : shown;
  }, [data, error, loadedAt, news, records, open, day]);
  // The newest fifty may not be all of today.
  const oldest = data?.bills.at(-1);
  const next = oldest?.day === day ? (data?.next ?? null) : null;
  return { bills, next, error, loadedAt: data ? loadedAt : undefined, reload };
}

/** One bill: from the server, or as this device last saw or made it. */
export function useBill(billId: string) {
  const own = useServer<{ bill: Bill }>(`${BILLING_PATH}/bills/${billId}`, {
    live: { recordIds: [billId] },
  });
  const online = useOnline();
  const kept = useKept<Listed>(NEWEST_PATH);
  const records = useDeviceRecords();
  const open = useOpenRecords();
  const news = useNews();
  const { data, error, loadedAt, reload } = own;
  useCatchUp(records, loadedAt, reload);
  const useOld = !online || isNoAnswer(error);
  const bill = useMemo(() => {
    if (!records || !news) return undefined;
    const old = useOld ? kept?.data.bills.find((b) => b.billId === billId) : undefined;
    const base = data?.bill ?? old;
    const from = data ? loadedAt : old ? kept?.loadedAt : 0;
    return withDevice(base ? [base] : [], { loadedAt: from, news, records, open }).find(
      (b) => b.billId === billId,
    );
  }, [data, loadedAt, kept, useOld, news, records, open, billId]);
  return { bill, error, reload };
}

const billedPath = (ids: string) => `${BILLING_PATH}/billed?orders=${ids}`;

/** Which lines of these orders are billed. `known` is false while nobody could say. */
export function useBilled(orderIds: readonly string[]) {
  const ids = orderIds.join(',');
  const path = billedPath(ids);
  const { data, loadedAt, error, reload } = useServer<{ lines: Billed[] }>(path, { live: true });
  const records = useDeviceRecords();
  const news = useNews();
  const online = useOnline();
  const device = useDevice();
  const [kept, setKept] = useState<ReadonlyMap<string, KnownLines>>();
  useCatchUp(records, loadedAt, reload);

  const answer = useMemo(
    () => (data ? byOrder(ids.split(','), loadedAt ?? 0, data.lines) : undefined),
    [data, loadedAt, ids],
  );
  // The address changes with the orders, so what was billed is kept as one value of the device.
  useEffect(() => {
    if (!device) return;
    if (answer) void keepLines(device, answer).catch(() => undefined);
    else if (!online || error) readLines(device).then(setKept, () => setKept(new Map()));
  }, [device, answer, online, error, path]);

  const known = answer ?? kept;
  const billed = useMemo(
    () =>
      known && news && records
        ? billedLines(ids.split(','), { known, news, records })
        : new Map<string, Billed>(),
    [ids, known, news, records],
  );
  return { billed, known: known !== undefined && news !== undefined && records !== undefined };
}

/** The same, asked once. Undefined: no answer, and what the device knows has to do. */
export async function askBilled(device: DockDevice, orderIds: readonly string[]) {
  const at = Date.now();
  try {
    const { lines } = await callServer<{ lines: Billed[] }>(billedPath(orderIds.join(',')), {
      timeoutMs: ANSWER_MS,
    });
    const answer = byOrder(orderIds, at, lines);
    await keepLines(device, answer).catch(() => undefined);
    return answer;
  } catch {
    return undefined;
  }
}

const FRESH_MS = 60_000;
let askedAt = 0;
/** After the tax was changed here. */
export const forgetMine = () => void (askedAt = 0);

/**
 * This device's numbers, tax settings and business details. Every billing screen asks for them, so
 * that they are there when the internet goes. Undefined while reading or in a browser without any.
 */
export function useMine(): { mine: Mine | undefined; refresh: () => Promise<Mine | undefined> } {
  const device = useDevice();
  const online = useOnline();
  const { can } = useSignedIn();
  const [mine, setMine] = useState<Mine>();
  const mayIssue = can('bills.issue');

  const refresh = useCallback(async () => {
    if (!device || !mayIssue) return undefined;
    const now = await askMine(device);
    askedAt = Date.now();
    setMine(now);
    return now;
  }, [device, mayIssue]);

  useEffect(() => {
    if (!device || !mayIssue) return undefined;
    let gone = false;
    const load = async () => {
      const here = await readMine(device);
      const isReady = here.series !== null && here.rules !== null && here.business !== null;
      // Without internet, what is here has to do.
      if (!gone && (isReady || !online)) setMine(here);
      if (!online || (isReady && Date.now() - askedAt < FRESH_MS)) return;
      try {
        const now = await askMine(device);
        askedAt = Date.now();
        if (!gone) setMine(now);
      } catch {
        if (!gone) setMine(here);
      }
    };
    void load().catch(() => undefined);
    return () => void (gone = true);
  }, [device, mayIssue, online]);
  return { mine, refresh };
}
