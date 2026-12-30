import {
  isNoAnswer,
  useDeviceRecords,
  useKept,
  useOnline,
  useOpenRecords,
  type DeviceRecord,
} from '@flicker/dock-sdk/ui';
import { useEffect, useMemo } from 'react';
import { useFresh } from './common';
import { OPEN_PATH, ORDERS_PATH, type Order } from './model';
import { staysOpen, withDevice, type PayRules } from './unsent';

interface Listed {
  orders: Order[];
  total: number;
  rules?: PayRules;
}
/** As a new restaurant has them, until this device has seen a list. */
const USUAL: PayRules = { counterPayFirst: true, kitchenAfterPayment: true };

/** Asks again once the server took something that the answer on the screen cannot have yet. */
function useCatchUp(
  records: readonly DeviceRecord[] | undefined,
  loadedAt: number | undefined,
  reload: (options: { background: boolean }) => void,
) {
  const sentAt = Math.max(0, ...(records ?? []).map((r) => r.sentAt ?? 0));
  const behind = sentAt > 0 && (loadedAt === undefined || sentAt >= loadedAt);
  useEffect(() => {
    if (behind) reload({ background: true });
  }, [behind, sentAt, reload]);
}

/** The open orders, with those that are only on this device. Works without internet. */
export function useOpenOrders() {
  const { data, error, loadedAt, reload } = useFresh<Listed>(OPEN_PATH, { keep: true });
  const records = useDeviceRecords();
  const open = useOpenRecords();
  useCatchUp(records, data ? loadedAt : 0, reload);
  const orders = useMemo(() => {
    if (!records) return undefined;
    const rules = data?.rules ?? USUAL;
    const shown = withDevice(data?.orders ?? [], { loadedAt, records, open, rules });
    // Nothing from the server yet: say so, unless this device has something of its own.
    if (!data && (shown.length === 0 || !error)) return undefined;
    return shown.filter(staysOpen);
  }, [data, error, loadedAt, records, open]);
  const listed = data?.orders.length ?? 0;
  return {
    orders,
    /** Also counts those that the answer left out. */
    total: orders ? orders.length + Math.max(0, (data?.total ?? 0) - listed) : 0,
    /** The server's list could not be had at all: `orders` are only this device's. */
    onlyHere: data === undefined,
    error,
    loadedAt: data ? loadedAt : undefined,
    reload,
  };
}

/** One order: from the server, or as this device last saw or saved it. */
export function useOrder(orderId: string) {
  const own = useFresh<{ order: Order; guestName?: string | null }>(
    `${ORDERS_PATH}/orders/${orderId}`,
  );
  const online = useOnline();
  const kept = useKept<Listed>(OPEN_PATH);
  const records = useDeviceRecords();
  const open = useOpenRecords();
  const { reload, error } = own;
  const mine = useMemo(
    () =>
      records?.filter(
        (r) => r.id === orderId || (r.body as { orderId?: string } | null)?.orderId === orderId,
      ),
    [records, orderId],
  );
  useCatchUp(mine, own.loadedAt, reload);

  const useKeptOne = !online || isNoAnswer(error);
  const found = useMemo(() => {
    if (!mine) return undefined;
    const old = useKeptOne ? kept?.data.orders.find((o) => o.orderId === orderId) : undefined;
    const base = own.data?.order ?? old;
    const loadedAt = own.data ? own.loadedAt : old ? kept?.loadedAt : 0;
    const rules = kept?.data.rules ?? USUAL;
    const order = withDevice(base ? [base] : [], { loadedAt, records: mine, open, rules }).find(
      (o) => o.orderId === orderId,
    );
    return order && { order, since: base ? loadedAt : undefined };
  }, [mine, own.data, own.loadedAt, kept, useKeptOne, open, orderId]);

  // Only the server knows what a diner typed: it is not kept on the device.
  const guestName = own.data?.guestName;
  return { order: found?.order, guestName, since: found?.since, error, reload };
}
