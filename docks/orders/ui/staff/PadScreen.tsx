import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { OfflineNote, useDocks, useFresh, useMe, Waiting } from './common';
import { Pad } from './Pad';
import { Sent } from './Sent';
import { OPEN_HREF, PAD_HREF, type Order } from './model';
import { Button, Empty } from '@flicker/ui';

export type Target =
  | { kind: 'counter' }
  | { kind: 'table'; tableId: string; name: string; sittingId: string }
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
        No internet. Orders cannot be saved now. What you pick stays here until you send it.
      </OfflineNote>
      {page === 'sent' ? (
        <Sent key={pageId} orderId={pageId} can={me.can} />
      ) : first === 'table' ? (
        <AtTable
          key={rest.split('/')[1]}
          tableId={id}
          tablesOn={docks.isOn('tables')}
          {...shared}
        />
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

function AtTable({
  tableId,
  tablesOn,
  ...shared
}: Shared & { tableId: string; tablesOn: boolean }) {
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
  return (
    <Pad
      {...shared}
      base={`${PAD_HREF}/table/${tableId}`}
      target={{
        kind: 'table',
        tableId,
        name: table.name,
        // Nobody sits there yet: sending the order seats them.
        sittingId: table.sittingId ?? newSitting(tableId),
      }}
    />
  );
}

/** The same id for one table until an order is sent, so that a second try seats one party. */
const sittings = new Map<string, string>();
function newSitting(tableId: string): string {
  const id = sittings.get(tableId) ?? crypto.randomUUID();
  sittings.set(tableId, id);
  return id;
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
