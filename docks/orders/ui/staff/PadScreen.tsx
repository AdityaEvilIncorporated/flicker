import {
  useDevice,
  useDeviceRecords,
  useKeepReady,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { useEffect, useState } from 'react';
import { Alerts } from '../preorders/ready';
import { handOver } from './cart';
import { OfflineNote, useFresh, Waiting } from './common';
import { Pad } from './Pad';
import { Sent } from './Sent';
import {
  FLOOR_PATH,
  isSettled,
  menuPath,
  OPEN_HREF,
  OPEN_PATH,
  orderHref,
  PAD_HREF,
  SETTLED,
} from './model';
import { useOrder } from './orders';
import { readyLetter } from './token';
import { partyOnDevice, withDevice, type ShownOrder } from './unsent';
import { Button, Empty } from '@flicker/ui';

export type Target =
  | { kind: 'counter' }
  /** To try everything out. It needs the internet, and is never kept on the device. */
  | { kind: 'practice' }
  /** `party` is who it is picked for, or null while nobody sits there. */
  | { kind: 'table'; tableId: string; name: string; practice: boolean; party: string | null }
  | { kind: 'add'; order: ShownOrder };

/** What the pad needs is asked again after this long, to be there when the internet goes. */
const READY_MS = 30 * 60_000;

/**
 * Every page of taking an order. What follows `pad/` says where the food goes, then the page:
 * `table/<id>/cart`, `add/<order>/` or `practice/cart`, or only the page for the counter.
 */
export default function PadScreen({ canChange, rest }: ScreenProps) {
  const parts = rest.split('/');
  const [first = '', id = ''] = parts;
  const practice = first === 'practice';
  const aimed = first === 'table' || first === 'add';
  const [page = '', pageId = ''] = parts.slice(aimed ? 2 : practice ? 1 : 0);
  const { person, can, isOn } = useSignedIn();
  const device = useDevice();
  const [menuOn, tablesOn, sends] = [isOn('menu'), isOn('tables'), isOn('delivery')];
  useKeepReady(
    canChange
      ? [
          ...(menuOn ? [menuPath('dine_in'), menuPath('parcel')] : []),
          ...(menuOn && sends ? [menuPath('delivery')] : []),
          ...(tablesOn ? [FLOOR_PATH] : []),
          OPEN_PATH,
        ]
      : [],
    READY_MS,
  );
  useEffect(() => {
    // If it fails now, the first order asks again.
    if (device && canChange) void readyLetter(device).catch(() => undefined);
  }, [device, canChange]);

  if (!canChange) {
    return (
      <Empty title="Orders is not taking new orders" action={<a href={OPEN_HREF}>See orders</a>}>
        Orders already taken can still be read.
      </Empty>
    );
  }

  const shared = { page, who: person.key, can, menuOn, kitchenOn: isOn('kitchen') };

  return (
    <div
      className={`column flex flex-col gap-3 ${page === '' || page === 'quick' ? 'lg:max-w-4xl' : ''}`}
    >
      {page !== 'sent' && first !== 'add' && (
        <OfflineNote>
          {practice
            ? 'No internet. A practice order needs it.'
            : device
              ? 'No internet. Orders are saved on this device and sent when it is back. Tell the kitchen yourself.'
              : 'No internet, so orders cannot be saved. What you pick is kept only while the app stays open.'}
        </OfflineNote>
      )}
      {page === '' && !aimed && <Alerts />}
      {page === 'sent' ? (
        <Sent key={pageId} orderId={pageId} can={can} />
      ) : first === 'table' ? (
        <AtTable key={id} at={id} tablesOn={tablesOn} {...shared} />
      ) : first === 'add' ? (
        <Adding key={id} orderId={id} {...shared} />
      ) : practice ? (
        <Pad {...shared} base={`${PAD_HREF}/practice`} target={{ kind: 'practice' }} />
      ) : (
        <Pad {...shared} base={PAD_HREF} target={{ kind: 'counter' }} />
      )}
    </div>
  );
}

interface Shared {
  page: string;
  who: string;
  can: (permission: string) => boolean;
  menuOn: boolean;
  kitchenOn: boolean;
}

const NO_RULES = { counterPayFirst: false, kitchenAfterPayment: false };

interface Floor {
  tables: { id: string; name: string; sittingId: string | null; practice?: boolean }[];
}

/** `at` is the table, and after `~` the party, when the link came from their table card. */
function AtTable({ at, tablesOn, ...shared }: Shared & { at: string; tablesOn: boolean }) {
  const [tableId = '', linked] = at.split('~');
  const { data, error, reload } = useFresh<Floor>(FLOOR_PATH, { keep: true });
  const records = useDeviceRecords();
  const table = data?.tables.find((t) => t.id === tableId);
  const counter = <Button onClick={() => (window.location.hash = PAD_HREF)}>Counter order</Button>;
  if (!tablesOn) {
    return (
      <Empty title="Tables is not on" action={counter}>
        Take the order at the counter instead.
      </Empty>
    );
  }
  if (!data || !records) return <Waiting error={error} reload={reload} what="the table" />;
  if (!table) return <Empty title="That table is no longer there" action={counter} />;
  // A party that was seated here without internet: their next order goes with the first.
  const mine = withDevice([], { loadedAt: undefined, records, open: [], rules: NO_RULES });
  const party = linked ?? table.sittingId ?? partyOnDevice(mine, tableId) ?? null;
  return <Party {...shared} at={at} table={table} party={party} />;
}

/** Keeps to the party it began with, also if they move or leave while their order is picked. */
function Party({
  at,
  table,
  party,
  ...shared
}: Shared & { at: string; table: Floor['tables'][number]; party: string | null }) {
  const [pinned] = useState(() => {
    if (party) handOver(`${shared.who}/free/${table.id}`, `${shared.who}/party/${party}`);
    return party;
  });
  return (
    <Pad
      {...shared}
      base={`${PAD_HREF}/table/${at}`}
      target={{
        kind: 'table',
        tableId: table.id,
        name: table.name,
        practice: table.practice === true,
        party: pinned,
      }}
    />
  );
}

function Adding({ orderId, ...shared }: Shared & { orderId: string }) {
  const { order, error, reload } = useOrder(orderId);
  const device = useDevice();
  if (!order) return <Waiting error={error} reload={reload} what="the order" />;
  // Said before anything is picked, also to who had this page open.
  if (isSettled(order)) {
    return (
      <Empty
        title="This order is paid"
        action={
          <Button onClick={() => (window.location.hash = orderHref(orderId))}>
            Back to the order
          </Button>
        }
      >
        {SETTLED}
      </Empty>
    );
  }
  return (
    <>
      <OfflineNote>
        {device
          ? `No internet. Items are saved on this device and sent when it is back. ${
              order.guests?.asks
                ? 'The guests are asked then, and nothing is made before they say OK.'
                : 'Tell the kitchen yourself.'
            }`
          : 'No internet, so orders cannot be saved. What you pick is kept only while the app stays open.'}
      </OfflineNote>
      {order.guests?.asks && <p>The guests have to say OK to what you add.</p>}
      <Pad {...shared} base={`${PAD_HREF}/add/${orderId}`} target={{ kind: 'add', order }} />
    </>
  );
}
