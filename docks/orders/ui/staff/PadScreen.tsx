import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { useState } from 'react';
import { Alerts } from '../preorders/ready';
import { handOver } from './cart';
import { OfflineNote, useDocks, useFresh, useMe, Waiting } from './common';
import { Pad } from './Pad';
import { Sent } from './Sent';
import { OPEN_HREF, PAD_HREF, type Order } from './model';
import { Button, Empty } from '@flicker/ui';

export type Target =
  | { kind: 'counter' }
  /** `party` is who it is picked for, or null while nobody sits there. */
  | { kind: 'table'; tableId: string; name: string; party: string | null }
  | { kind: 'add'; order: Order };

/**
 * Every page of taking an order. What follows `pad/` says where the food goes, then the page:
 * `table/<id>/cart` or `add/<order>/`, or only the page for the counter.
 */
export default function PadScreen({ canChange, rest }: ScreenProps) {
  const parts = rest.split('/');
  const [first = '', id = ''] = parts;
  const aimed = first === 'table' || first === 'add';
  const [page = '', pageId = ''] = aimed ? parts.slice(2) : parts;
  const me = useMe();
  const docks = useDocks();

  if (!canChange) {
    return (
      <Empty title="Orders is not taking new orders" action={<a href={OPEN_HREF}>See orders</a>}>
        Orders already taken can still be read.
      </Empty>
    );
  }
  if (!me.me) return <Waiting error={me.error} reload={me.reload} what="your sign-in" />;
  if (!docks.isOn) return <Waiting error={docks.error} reload={docks.reload} what="the features" />;

  const who = `${me.me.restaurantId}/${me.me.staff?.id ?? 'owner'}`;
  const shared = {
    page,
    who,
    can: me.can,
    menuOn: docks.isOn('menu'),
    kitchenOn: docks.isOn('kitchen'),
  };

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <OfflineNote>
        No internet, so orders cannot be saved. What you pick is kept only while the app stays open.
      </OfflineNote>
      {page === '' && !aimed && <Alerts />}
      {page === 'sent' ? (
        <Sent key={pageId} orderId={pageId} can={me.can} />
      ) : first === 'table' ? (
        <AtTable key={id} at={id} tablesOn={docks.isOn('tables')} {...shared} />
      ) : first === 'add' ? (
        <Adding key={id} orderId={id} {...shared} />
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

interface Floor {
  tables: { id: string; name: string; sittingId: string | null }[];
}

/** `at` is the table, and after `~` the party, when the link came from their table card. */
function AtTable({ at, tablesOn, ...shared }: Shared & { at: string; tablesOn: boolean }) {
  const [tableId = '', linked] = at.split('~');
  const { data, error, reload } = useFresh<Floor>('/api/docks/tables');
  const table = data?.tables.find((t) => t.id === tableId);
  const counter = <Button onClick={() => (window.location.hash = PAD_HREF)}>Counter order</Button>;
  if (!tablesOn) {
    return (
      <Empty title="Tables is not on" action={counter}>
        Take the order at the counter instead.
      </Empty>
    );
  }
  if (!data) return <Waiting error={error} reload={reload} what="the table" />;
  if (!table) return <Empty title="That table is no longer there" action={counter} />;
  return <Party {...shared} at={at} table={table} party={linked ?? table.sittingId} />;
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
      target={{ kind: 'table', tableId: table.id, name: table.name, party: pinned }}
    />
  );
}

function Adding({ orderId, ...shared }: Shared & { orderId: string }) {
  const { data, error, reload } = useFresh<{ order: Order }>(`/api/docks/orders/orders/${orderId}`);
  if (!data) return <Waiting error={error} reload={reload} what="the order" />;
  return (
    <Pad
      {...shared}
      base={`${PAD_HREF}/add/${orderId}`}
      target={{ kind: 'add', order: data.order }}
    />
  );
}
