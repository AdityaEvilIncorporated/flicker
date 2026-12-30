import { type ScreenProps, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Empty, OrderingOff, useToast } from '@flicker/ui';
import { CalendarPlus } from 'lucide-react';
import { useToken } from '../staff/token';
import {
  CARD,
  Header,
  OfflineNote,
  problemText,
  Refresh,
  send,
  useFresh,
  useSave,
  Waiting,
} from '../staff/common';
import { itemsText, ORDERS_PATH, orderHref, pieces, rupees } from '../staff/model';
import { PickupLink } from './links';
import { isForToday, NEW_PREORDER_HREF, whenText, type Preorder } from './model';

/** Held for later or sent by a diner. Once sent to the kitchen they are ordinary orders. */
export default function PreordersScreen({ canChange, canFinish }: ScreenProps) {
  const { data, error, reload } = useFresh<{ preorders: Preorder[]; total: number }>(
    `${ORDERS_PATH}/preorders`,
  );
  const { can, orderingOff } = useSignedIn();
  const takes = canFinish && can('orders.take');
  const all = data?.preorders;
  const groups: [string, Preorder[]][] = [
    ['To accept', all?.filter((p) => p.waiting) ?? []],
    ['Today', all?.filter((p) => !p.waiting && isForToday(p)) ?? []],
    ['Later', all?.filter((p) => !p.waiting && !isForToday(p)) ?? []],
  ];

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <OfflineNote />
      <Header
        title={data ? `Pre-orders (${data.total})` : 'Pre-orders'}
        action={
          <span className="flex items-center gap-1">
            <Refresh onClick={() => reload()} />
            {takes && canChange && (
              <a
                href={NEW_PREORDER_HREF}
                className="flex min-h-touch items-center gap-2 rounded bg-primary px-4 text-label-lg text-on-primary"
              >
                <CalendarPlus aria-hidden className="size-5" />
                New
              </a>
            )}
          </span>
        }
      />
      {orderingOff && <OrderingOff listed={groups.some(([, list]) => list.length > 0)} />}
      {!all ? (
        <Waiting error={error} reload={reload} what="the pre-orders" />
      ) : all.length === 0 ? (
        <Empty title="No pre-orders">
          Orders for later, and orders from phones, show here until they go to the kitchen.
        </Empty>
      ) : (
        groups.map(
          ([title, list]) =>
            list.length > 0 && (
              <section key={title} aria-label={title} className="flex flex-col gap-2">
                <h3 className="text-label-lg text-on-surface-variant">{title}</h3>
                {list.map((p) => (
                  <Card key={p.orderId} preorder={p} takes={takes} reload={reload} />
                ))}
              </section>
            ),
        )
      )}
      {all && data.total > all.length && (
        <p>Only the first {all.length} are shown. The rest follow as these are dealt with.</p>
      )}
      {takes && canChange && <PickupLink />}
    </div>
  );
}

function Card({
  preorder: p,
  takes,
  reload,
}: {
  preorder: Preorder;
  takes: boolean;
  reload: () => void;
}) {
  const { run, busy } = useSave();
  const takeToken = useToken();
  const toast = useToast();
  const about = `preorder ${p.orderId}`;
  const attempt = (work: () => Promise<unknown>, done: string) =>
    void run(async () => {
      try {
        await work();
        toast(done, { about });
      } catch (failure) {
        toast(problemText(failure), { failed: true, about });
      }
      reload();
    });
  const accept = () =>
    attempt(
      () =>
        // The order id names the change: saying yes twice is the same yes.
        send(`/preorders/${p.orderId}/accept`, { body: {}, recordId: p.orderId }),
      'Accepted',
    );
  const sendNow = () =>
    attempt(async () => {
      const token = await takeToken();
      await send(`/orders/${p.orderId}/place`, { body: { token } });
    }, 'Sent to the kitchen');
  const first = p.lines.filter((l) => !l.cancelled);
  const name = p.guestName ?? p.customerName;
  const listedAs =
    p.guestName !== null && p.customerName !== null && p.customerName !== p.guestName
      ? p.customerName
      : null;
  return (
    <article aria-label={name ?? whenText(p.pickupAt)} className={CARD}>
      <a href={orderHref(p.orderId)} className="block p-3">
        <span className="flex justify-between gap-2">
          <span className="text-label-lg text-primary">{whenText(p.pickupAt)}</span>
          <span className="text-label text-on-surface-variant">
            {p.channel === 'dine_in' ? 'Eat here' : 'Collect'}
          </span>
        </span>
        <span className="block break-words text-title">{name ?? 'No name'}</span>
        {listedAs !== null && (
          <span className="block break-words text-label">
            This number is on your list as {listedAs}
          </span>
        )}
        <span className="block break-words text-on-surface-variant">
          {first
            .map((l) =>
              l.amount.unit === 'piece'
                ? `${l.amount.count} × ${l.name}`
                : `${l.amount.grams} g ${l.name}`,
            )
            .join(', ')}
        </span>
        <span className="mt-1 flex justify-between">
          <span>{itemsText(pieces(first))}</span>
          <span>Total {rupees(p.totalPaise)}</span>
        </span>
      </a>
      {takes && (
        <div className="flex gap-2 p-3">
          {p.waiting ? (
            <>
              <Button block busy={busy} onClick={accept}>
                Accept
              </Button>
              <Button
                block
                look="secondary"
                onClick={() => (window.location.hash = `${orderHref(p.orderId)}/cancel/all`)}
              >
                Reject
              </Button>
            </>
          ) : (
            <Button block look="secondary" busy={busy} onClick={sendNow}>
              Send to kitchen
            </Button>
          )}
        </div>
      )}
    </article>
  );
}
