import { callServer, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Empty, ErrorState, Loading, OrderingOff, QrDisplay } from '@flicker/ui';
import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Header, useMe } from './common';
import { tableLink } from './link';
import { ORDERS_HREF, PLACES_HREF, QR_PATH, rupees, type Code, type OrderPage } from './model';

interface Practice {
  readonly place: { readonly placeId: string; readonly name: string };
  readonly code: Code;
  /** Table orders go to WhatsApp, so none can come back here. */
  readonly whatsapp: boolean;
}

/** The code to practise an order with. `tableId` is the practice table it was opened from. */
export function PracticeCode({ tableId }: { tableId: string | undefined }) {
  const { orderingOff } = useSignedIn();
  const me = useMe();
  const [shown, setShown] = useState<Practice>();
  const [failed, setFailed] = useState(false);
  const orders = useServer<OrderPage>(`${QR_PATH}/orders?status=waiting&limit=50`, {
    live: true,
  });
  const load = useCallback(() => {
    setFailed(false);
    callServer<Practice>(`${QR_PATH}/practice`, {
      method: 'POST',
      body: tableId === undefined ? {} : { tableId },
    }).then(setShown, () => setFailed(true));
  }, [tableId]);
  useEffect(() => {
    if (!orderingOff) load();
  }, [orderingOff, load]);
  const waiting = orders.data?.orders.filter((o) => o.practice) ?? [];
  const back =
    tableId !== undefined ? '#/d/tables/floor' : me.kind === 'owner' ? '#/setup' : PLACES_HREF;

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header back={back} title="Practise an order by QR" />
      {orderingOff ? (
        <>
          <OrderingOff />
          <p>You can practise here once it is on again.</p>
        </>
      ) : failed ? (
        <ErrorState
          title="Could not get the code"
          action={<Button onClick={load}>Try again</Button>}
        >
          Check the internet, then try again.
        </ErrorState>
      ) : !shown ? (
        <Loading />
      ) : shown.whatsapp ? (
        <Empty title="Table orders go to WhatsApp">
          They do not come back here, so there is nothing to practise. You can change this in QR
          ordering.
        </Empty>
      ) : (
        <>
          <p>Scan this with your phone and order as a guest would. The order comes back here.</p>
          <div className="mx-auto w-56">
            <QrDisplay value={tableLink(window.location, shown.code.code)} label="Practice code" />
          </div>
          <p className="text-center text-title">{shown.place.name}</p>
          {waiting.map((order) => (
            <a
              key={order.orderId}
              href={`${ORDERS_HREF}/${order.orderId}`}
              className="flex min-h-touch items-center justify-between gap-3 rounded-md border border-secondary bg-secondary-container px-3 text-on-secondary-container"
            >
              <span className="text-label-lg">Order waiting</span>
              <span className="flex items-center gap-1">
                {rupees(order.totalPaise)}
                <ChevronRight aria-hidden className="size-5" />
              </span>
            </a>
          ))}
          <p className="text-caption text-on-surface-variant">
            This code is only for practice. Do not put it on a table.
          </p>
        </>
      )}
    </div>
  );
}
