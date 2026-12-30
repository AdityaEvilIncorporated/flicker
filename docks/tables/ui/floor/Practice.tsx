import { useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Empty, Loading } from '@flicker/ui';
import { useEffect, useRef } from 'react';
import { Header, useSave } from './common';
import { TableGrid } from './Grid';
import { FLOOR_HREF, type Floor } from './model';

const QR_CODE_HREF = '#/d/qr/places/practice';

/** The practice tables on their own. Opening this page puts them out if they are not. */
export function PracticeTables({
  floor,
  now,
  mayManage,
  owner,
  hrefOf,
  onFree,
  reload,
}: {
  floor: Floor;
  now: number;
  mayManage: boolean;
  owner: boolean;
  hrefOf: (sittingId: string) => string;
  onFree: ((tableId: string) => void) | undefined;
  reload: () => void;
}) {
  const { can, isOn, orderingOff } = useSignedIn();
  const { save, busy } = useSave(reload);
  const tables = floor.tables.filter((t) => t.practice);
  const back = owner ? '#/setup' : FLOOR_HREF;
  const asked = useRef(false);
  const missing = mayManage && tables.length === 0;
  const open = () => void save({ path: '/practice' });
  useEffect(() => {
    // Once: after they are put away, this page must not bring them back.
    if (!missing || asked.current) return;
    asked.current = true;
    open();
  });

  return (
    <section className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header back={back} title="Practice tables" />
      <p>
        Seat a party here, move it and free the table, as on a real evening. These tables are never
        offered to real guests, and nothing at them is counted.
      </p>
      {tables.length > 0 ? (
        <TableGrid
          practice
          label="Practice tables"
          tables={tables}
          sittings={new Map(floor.sittings.map((s) => [s.sittingId, s]))}
          now={now}
          hrefOf={hrefOf}
          onFree={onFree}
        />
      ) : busy ? (
        <Loading rows={2} />
      ) : (
        <Empty
          title="No practice tables are out"
          action={mayManage ? <Button onClick={open}>Put them out</Button> : undefined}
        >
          {mayManage ? undefined : 'The owner or a manager can put them out.'}
        </Empty>
      )}
      {tables.length > 0 && isOn('qr') && !orderingOff && can('docks.manage') && (
        <a
          href={QR_CODE_HREF}
          className="flex min-h-touch items-center justify-center rounded border border-outline bg-surface-bright px-3 text-label-lg"
        >
          Practise an order by QR
        </a>
      )}
      {tables.length > 0 && mayManage && (
        <Button
          look="quiet"
          busy={busy}
          onClick={async () => {
            asked.current = true;
            if (await save({ path: '/practice/end' })) window.location.hash = back;
          }}
        >
          Put these tables away
        </Button>
      )}
    </section>
  );
}
