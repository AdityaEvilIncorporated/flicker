import { Button, cx, Empty } from '@flicker/ui';
import { Check, CircleX, CookingPot, Hourglass, Utensils, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { amountText, clock, money, taxWord, type Order, type OrderLine } from './data';

interface Look {
  readonly word: string;
  readonly icon: LucideIcon;
  readonly tone: string;
}

const GOOD = 'border-primary bg-primary-container text-on-primary-container';
const WAIT = 'border-secondary bg-secondary-container text-on-secondary-container';
const BAD = 'border-error bg-error-container text-on-error-container';

function lookOf(order: Order): Look {
  if (order.status === 'waiting') {
    return { word: 'Waiting for your waiter', icon: Hourglass, tone: WAIT };
  }
  if (order.status === 'rejected') return { word: 'Not accepted', icon: CircleX, tone: BAD };
  if (order.status === 'withdrawn')
    return { word: 'Cancelled by your table', icon: CircleX, tone: BAD };
  switch (order.stage) {
    case 'preparing':
      return { word: 'Being made', icon: CookingPot, tone: GOOD };
    case 'ready':
      return { word: 'Ready', icon: Check, tone: GOOD };
    case 'served':
    case 'collected':
      return { word: 'Served', icon: Utensils, tone: GOOD };
    case 'cancelled':
      return { word: 'Cancelled', icon: CircleX, tone: BAD };
    default:
      return { word: 'Accepted', icon: Check, tone: GOOD };
  }
}

const STATE_WORDS = {
  new: 'In the queue',
  preparing: 'Being made',
  ready: 'Ready',
  served: 'Served',
  cancelled: 'Cancelled',
} as const;

const lineState = (line: OrderLine) =>
  line.cancelled !== null ? 'Cancelled' : line.state ? STATE_WORDS[line.state] : undefined;

export function OrdersView({
  orders,
  waitMinutes,
  change,
  onMenu,
  onCart,
}: {
  orders: readonly Order[];
  waitMinutes: number | null;
  change: (path: string, method: 'POST', body: unknown) => Promise<string | undefined>;
  onMenu: () => void;
  onCart: () => void;
}) {
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<{ orderId: string; text: string }>();

  const withdraw = async (orderId: string) => {
    setBusy(orderId);
    setProblem(undefined);
    const failed = await change(`/orders/${orderId}/withdraw`, 'POST', { restoreToCart: true });
    setBusy(undefined);
    if (failed === undefined) onCart();
    else setProblem({ orderId, text: failed });
  };

  if (orders.length === 0) {
    return (
      <Empty title="Nothing ordered yet" action={<Button onClick={onMenu}>Go to the menu</Button>}>
        What your table sends is shown here.
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {waitMinutes !== null &&
        orders.some(
          (o) =>
            o.status === 'waiting' ||
            (o.status === 'accepted' && (o.stage === 'accepted' || o.stage === 'preparing')),
        ) && (
          <p className="rounded-md border border-outline-variant bg-surface-bright p-3">
            Food is taking about <strong>{waitMinutes} minutes</strong> just now.
          </p>
        )}
      {orders.map((order) => {
        const { word, icon: Icon, tone } = lookOf(order);
        return (
          <section
            key={order.orderId}
            aria-label={`Order sent at ${clock.format(new Date(order.sentAt))}`}
            className="flex flex-col gap-2 rounded-md border border-outline-variant bg-surface-bright p-3"
          >
            <p role="status" className={cx('flex gap-2 rounded border p-2 text-title', tone)}>
              <Icon aria-hidden className="size-5 shrink-0 self-center" />
              {word}
            </p>
            {order.status === 'rejected' && order.rejectReason && (
              <p className="break-words">{order.rejectReason}</p>
            )}
            <p className="text-caption text-on-surface-variant">
              Sent at {clock.format(new Date(order.sentAt))}
            </p>
            <ul className="divide-y divide-outline-variant">
              {order.lines.map((line) => (
                <li key={line.lineId} className="flex justify-between gap-3 py-2">
                  <span className="min-w-0 break-words">
                    {amountText(line.amount)} {line.name}
                    {line.variantName && ` (${line.variantName})`}
                    {lineState(line) && (
                      <span className="block text-caption">{lineState(line)}</span>
                    )}
                  </span>
                  <span className={cx('shrink-0', line.cancelled !== null && 'line-through')}>
                    {money(line.linePaise)}
                  </span>
                </li>
              ))}
            </ul>
            <p className="flex justify-between gap-3 text-label-lg">
              <span>Total, {taxWord(order.lines.map((l) => l.taxClass))}</span>
              <span>{money(order.totalPaise)}</span>
            </p>
            {order.status === 'waiting' && (
              <Button
                block
                look="secondary"
                busy={busy === order.orderId}
                onClick={() => void withdraw(order.orderId)}
              >
                Cancel and edit the cart
              </Button>
            )}
            {problem?.orderId === order.orderId && (
              <p role="alert" className="text-error">
                {problem.text}
              </p>
            )}
          </section>
        );
      })}
      <Button block onClick={onMenu}>
        Add more
      </Button>
    </div>
  );
}
