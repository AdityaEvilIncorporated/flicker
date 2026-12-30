import type { ForKitchen, KitchenNews } from '@flicker/schemas';
import { useEffect, useMemo, useState } from 'react';
import { useOpenOf, useRecordsOf, useWholeDevice, type DeviceRecord } from './device';

export type { ForKitchen };

/** What a record of another dock, on this device, means for the cook. */
export interface KitchenRecord extends KitchenNews {
  readonly recordId: string;
  readonly madeAt: string;
  /** Someone else's: it came to this device by QR. */
  readonly received: boolean;
  /**
   * waiting: only here. sent: the server took it at `sentAt`, and its own ticket is on the way. held:
   * the server waits for a manager. refused: the server will not take it.
   */
  readonly state: 'waiting' | 'sent' | 'held' | 'refused';
  readonly sentAt: number | undefined;
}

export function readNews(
  forKitchen: ForKitchen,
  record: DeviceRecord,
  isHeld: boolean,
): KitchenRecord | undefined {
  const read = forKitchen[record.kind];
  const { id, madeAt, sentAt, received = false } = record;
  if (!read || record.state === 'seen' || record.outcome?.status === 'dismissed') return undefined;
  try {
    const state = { stuck: 'refused', waiting: 'waiting', sent: isHeld ? 'held' : 'sent' } as const;
    const news = read({ id, body: record.body });
    return { ...news, recordId: id, madeAt, received, state: state[record.state], sentAt };
  } catch {
    // Made by an older or newer app.
    return undefined;
  }
}

/**
 * Orders of other docks that this device saved or took in by QR, as the cook needs them, oldest
 * first. Undefined while reading. The docks say what their records mean: see `forKitchen` in
 * SCREENS.md.
 */
export function useKitchenNews(): readonly KitchenRecord[] | undefined {
  const device = useWholeDevice();
  const [forKitchen, setForKitchen] = useState<ForKitchen>();
  useEffect(() => {
    if (!device) return undefined;
    let gone = false;
    device.forKitchen().then(
      (all) => !gone && setForKitchen(() => all),
      // Without the words of the other docks there is no news.
      () => !gone && setForKitchen(() => ({})),
    );
    return () => void (gone = true);
  }, [device]);
  const isWanted = useMemo(
    () => forKitchen && ((kind: string) => Object.hasOwn(forKitchen, kind)),
    [forKitchen],
  );
  const records = useRecordsOf(isWanted);
  const open = useOpenOf('for-kitchen', isWanted, records);
  return useMemo(() => {
    if (!device) return [];
    if (!forKitchen || !records) return undefined;
    const held = new Set(open.filter((o) => o.status === 'held').map((o) => o.id));
    return records.flatMap((r) => readNews(forKitchen, r, held.has(r.id)) ?? []);
  }, [device, forKitchen, records, open]);
}
