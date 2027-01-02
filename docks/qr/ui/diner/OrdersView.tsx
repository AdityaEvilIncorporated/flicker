import { Button, cx, Dialog, Empty } from '@flicker/ui';
import {
  Check,
  CircleX,
  CookingPot,
  Hourglass,
  PencilLine,
  Utensils,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { ChangeLines, totalAfter, waitingChange, wasConfirmedAtTable } from '../changes';
import { amountText, clock, money, taxWord, underway, type Order, type OrderLine } from './data';

interface Look {
  readonly word: string;
  readonly icon: LucideIcon;
  readonly tone: string;
}

const GOOD = 'text-primary';
const WAIT = 'text-secondary';
const BAD = 'text-error';

function lookOf(order: Order): Look {
  if (waitingChange(order)) {
    return { word: 'Your waiter changed this order', icon: PencilLine, tone: WAIT };
  }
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

/** First what they have to answer, then what is still to come, then the rest. */
function rank(order: Order): number {
  if (waitingChange(order)) return 0;
  return underway(order) ? 1 : 2;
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
  billComes,
  waitMinutes,
  change,
  onMenu,
  onCart,
  onCall,
}: {
  orders: readonly Order[];
  /** Their bill stands above once there is one. It also holds what a waiter took down. */
  billComes: boolean;
  waitMinutes: number | null;
  change: (
    path: string,
    method: 'POST',
    body?: unknown,
    recordId?: string,
  ) => Promise<string | undefined>;
  onMenu: () => void;
  onCart: () => void;
  onCall: () => void;
}) {
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<{ orderId: string; text: string }>();

  /** The dish that someone is about to say they did not order. */
  const [doubted, setDoubted] = useState<{ id: string; order: Order; line: OrderLine }>();

  const act = async (orderId: string, key: string, path: string, body?: unknown, id?: string) => {
    setBusy(key);
    setProblem(undefined);
    const failed = await change(path, 'POST', body, id);
    setBusy(undefined);
    if (failed !== undefined) setProblem({ orderId, text: failed });
    return failed === undefined;
  };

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
      <Empty
        title={billComes ? 'No orders sent by phone' : 'Nothing ordered yet'}
        action={
          <Button look={billComes ? 'secondary' : 'primary'} onClick={onMenu}>
            Go to the menu
          </Button>
        }
      >
        {billComes
          ? 'What your waiter took down comes on your bill.'
          : 'What your table sends is shown here.'}
      </Empty>
    );
  }

  const sorted = [...orders].sort((a, b) => rank(a) - rank(b));
  return (
    <div className="flex flex-col gap-4">
      {waitMinutes !== null &&
        orders.some(
          (o) =>
            o.status === 'waiting' ||
            (o.status === 'accepted' && (o.stage === 'accepted' || o.stage === 'preparing')),
        ) && (
          <p>
            Food is taking about <strong>{waitMinutes} minutes</strong> just now.
          </p>
        )}
      {sorted.map((order) => {
        const { word, icon: Icon, tone } = lookOf(order);
        const asked = waitingChange(order);
        const total = asked ? totalAfter(order, asked) : order.totalPaise;
        const live = order.status === 'waiting' || order.status === 'accepted';
        return (
          <section
            key={order.orderId}
            aria-label={`Order sent at ${clock.format(new Date(order.sentAt))}`}
            className="flex flex-col gap-2 border-t-2 border-on-surface pt-4 pb-2"
          >
            <p role="status" className={cx('flex items-center gap-2 text-headline', tone)}>
              <Icon aria-hidden className="size-6 shrink-0" />
              {word}
            </p>
            {order.status === 'rejected' && order.rejectReason && (
              <p className="break-words text-body-lg">{order.rejectReason}</p>
            )}
            <p className="text-on-surface-variant">
              Sent at {clock.format(new Date(order.sentAt))}
            </p>
            {!asked && wasConfirmedAtTable(order) && (
              <p className="flex items-center gap-2 text-caption">
                <Check aria-hidden className="size-4 shrink-0" />
                Changed by your waiter, confirmed at the table
              </p>
            )}
            {asked && (
              <div className="flex flex-col gap-3 py-1">
                {asked.reason !== null && <p className="break-words">“{asked.reason}”</p>}
                <ChangeLines order={order} change={asked} />
                <p>
                  {asked.kind === 'add'
                    ? 'These are added only if you say OK.'
                    : 'Your order goes on only after you answer.'}
                </p>
                <Button
                  block
                  busy={busy === `${asked.changeId} agree`}
                  onClick={() =>
                    void act(
                      order.orderId,
                      `${asked.changeId} agree`,
                      `/orders/${order.orderId}/changes/${asked.changeId}/agree`,
                    )
                  }
                >
                  OK, looks good ({money(total)})
                </Button>
                <div className="grid grid-cols-2 gap-3">
                  <Button
                    look="secondary"
                    busy={busy === `${asked.changeId} decline`}
                    onClick={() =>
                      void act(
                        order.orderId,
                        `${asked.changeId} decline`,
                        `/orders/${order.orderId}/changes/${asked.changeId}/decline`,
                      )
                    }
                  >
                    {asked.kind === 'add' ? 'No, thanks' : 'No, keep mine'}
                  </Button>
                  <Button look="secondary" onClick={onCall}>
                    Ask waiter
                  </Button>
                </div>
                {asked.kind === 'add' && <h3 className="pt-2 text-label-lg">On your order now</h3>}
              </div>
            )}
            {asked?.kind !== 'edit' && (
              <>
                <ul className="divide-y divide-outline-variant">
                  {order.lines.map((line) => (
                    <li key={line.lineId} className="flex justify-between gap-3 py-2">
                      <span className="min-w-0 break-words">
                        {amountText(line.amount)} {line.name}
                        {line.variantName && ` (${line.variantName})`}
                        {lineState(line) && (
                          <span className="block text-caption">{lineState(line)}</span>
                        )}
                        {live &&
                          line.cancelled === null &&
                          order.stage !== 'cancelled' &&
                          (order.disputes.some((d) => d.lineId === line.lineId) ? (
                            <span role="status" className="block text-label text-error">
                              Your waiter knows you did not order this
                            </span>
                          ) : (
                            <button
                              type="button"
                              aria-label={`I didn’t order this: ${line.name}`}
                              onClick={() => setDoubted({ id: crypto.randomUUID(), order, line })}
                              className="-my-1 flex min-h-touch items-center text-label underline"
                            >
                              I didn’t order this
                            </button>
                          ))}
                      </span>
                      <span className={cx('shrink-0', line.cancelled !== null && 'line-through')}>
                        {money(line.linePaise)}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="flex justify-between gap-3 border-t border-outline-variant pt-2 text-label-lg">
                  <span>Total, {taxWord(order.lines.map((l) => l.taxClass))}</span>
                  <span>{money(order.totalPaise)}</span>
                </p>
              </>
            )}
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
      <Dialog
        open={doubted !== undefined}
        onClose={() => setDoubted(undefined)}
        title={`You did not order ${doubted?.line.name ?? 'this'}?`}
        actions={
          <>
            <Button look="secondary" onClick={() => setDoubted(undefined)}>
              Go back
            </Button>
            <Button
              busy={busy === doubted?.id}
              onClick={() => {
                if (!doubted) return;
                const { id, order, line } = doubted;
                void act(
                  order.orderId,
                  id,
                  `/orders/${order.orderId}/disputes`,
                  { id, lineId: line.lineId },
                  id,
                ).then(() => setDoubted(undefined));
              }}
            >
              Tell the waiter
            </Button>
          </>
        }
      >
        <p>Your waiter comes to sort it out. It stays on the order until then.</p>
      </Dialog>
    </div>
  );
}
