import { Button, Empty, Field, Stepper } from '@flicker/ui';
import { Trash2, Users } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  GRAM_STEP,
  grams,
  MAX_GRAMS,
  MAX_PIECES,
  money,
  taxWord,
  type Cart,
  type CartItem,
} from './data';

export type Change = (
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: unknown,
  recordId?: string,
) => Promise<string | undefined>;

/** The one cart that everyone at the table adds to. */
export function CartView({
  cart,
  paused,
  off,
  waiting,
  onOrders,
  change,
  note,
  setNote,
  weak,
  onCode,
  onSent,
  onMenu,
}: {
  cart: Cart;
  paused: boolean;
  /** Ordering in the app is off: the cart can be shown to a waiter, not sent. */
  off: boolean;
  /** An order of this table waits for staff. */
  waiting: boolean;
  onOrders: () => void;
  change: Change;
  note: string;
  setNote: (note: string) => void;
  /** Nothing gets through from this phone now. */
  weak: boolean;
  /** Shows the cart as a code. Missing while this phone cannot. */
  onCode?: () => void;
  onSent: () => void;
  onMenu: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  // The same ids when the same cart is sent again, so a lost answer makes no second order.
  const attempt = useRef<{ version: number; orderId: string; requestId: string }>(undefined);

  const act = async (work: () => Promise<string | undefined>) => {
    setBusy(true);
    setProblem(undefined);
    const failed = await work();
    setBusy(false);
    setProblem(failed);
    return failed === undefined;
  };

  const send = async () => {
    if (attempt.current?.version !== cart.version) {
      attempt.current = {
        version: cart.version,
        orderId: crypto.randomUUID(),
        requestId: crypto.randomUUID(),
      };
    }
    const { orderId, requestId } = attempt.current;
    const sent = await act(() =>
      change(
        '/cart/send',
        'POST',
        { orderId, cartVersion: cart.version, ...(note.trim() ? { note: note.trim() } : {}) },
        requestId,
      ),
    );
    if (sent) onSent();
  };

  if (cart.items.length === 0 && waiting) {
    // Sent from another phone, or from this one though the answer was lost.
    return (
      <Empty
        title="Your order is with your waiter"
        action={<Button onClick={onOrders}>See your orders</Button>}
      >
        The cart is empty until someone adds more.
      </Empty>
    );
  }
  if (cart.items.length === 0) {
    return (
      <Empty title="The cart is empty" action={<Button onClick={onMenu}>Go to the menu</Button>}>
        Dishes that anyone at your table adds are shown here.
      </Empty>
    );
  }

  const gone = cart.items.some((item) => item.price === null);
  return (
    <div className="flex flex-col gap-4">
      <p className="flex gap-2 text-on-surface-variant">
        <Users aria-hidden className="size-5 shrink-0" />
        Everyone at your table can see and change this cart before it is sent.
      </p>
      <ul className="panel-rows divide-y divide-outline-variant">
        {cart.items.map((item) => (
          <Line
            key={item.lineId}
            item={item}
            disabled={busy}
            set={(amount) =>
              void act(() => change(`/cart/items/${item.lineId}`, 'PATCH', { amount }))
            }
            remove={() => void act(() => change(`/cart/items/${item.lineId}`, 'DELETE'))}
          />
        ))}
      </ul>
      <p className="flex items-center justify-between gap-3 panel px-4 py-3 text-title">
        <span>
          Total, {taxWord(cart.items.flatMap((i) => (i.price ? [i.price.taxClass] : [])))}
        </span>
        <span className="figure text-headline">{money(cart.totalPaise)}</span>
      </p>
      {!off && (
        <Field
          label="Note for your waiter"
          value={note}
          maxLength={300}
          onChange={(e) => setNote(e.target.value)}
        />
      )}
      {problem && (
        <p role="alert" className="text-error">
          {problem}
        </p>
      )}
      {weak && onCode && (
        <>
          <Button block disabled={gone} onClick={onCode}>
            Show a QR to your waiter
          </Button>
          {gone && <p>Remove what is no longer available first.</p>}
        </>
      )}
      {!off && (
        <>
          <Button
            block
            look={weak && onCode ? 'secondary' : 'primary'}
            busy={busy}
            disabled={paused}
            onClick={() => void send()}
          >
            {weak ? 'Try to send it' : 'Send to your waiter'}
          </Button>
          <Button block look="secondary" onClick={onMenu}>
            Add more
          </Button>
        </>
      )}
    </div>
  );
}

function Line({
  item,
  disabled,
  set,
  remove,
}: {
  item: CartItem;
  disabled: boolean;
  set: (amount: CartItem['amount']) => void;
  remove: () => void;
}) {
  const { price, amount } = item;
  const weighed = amount.unit === 'gram';
  const quantity = (weighed ? amount.grams : amount.count) ?? 1;
  const step = weighed ? GRAM_STEP : 1;
  const to = (q: number): CartItem['amount'] =>
    weighed ? { unit: 'gram', grams: q } : { unit: 'piece', count: q };
  const name = price
    ? price.variantName
      ? `${price.name} (${price.variantName})`
      : price.name
    : 'No longer available';
  const extras = price?.choices.map((c) => (c.count > 1 ? `${c.count} × ${c.name}` : c.name));

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex justify-between gap-3">
        <span className="min-w-0 break-words text-body-lg font-semibold">{name}</span>
        {price && <span className="shrink-0 text-label-lg">{money(price.linePaise)}</span>}
      </div>
      {extras && extras.length > 0 && <p className="break-words">{extras.join(', ')}</p>}
      {item.note && <p className="break-words">Note: {item.note}</p>}
      <div className="flex items-center justify-between gap-3">
        <span className="text-caption text-on-surface-variant">
          {item.addedByMe ? 'Added by you' : 'Added by someone at your table'}
        </span>
        <div className="flex items-center gap-1">
          {price ? (
            <Stepper
              label={name}
              text={weighed ? grams(quantity) : String(quantity)}
              less={!disabled && quantity > step ? () => set(to(quantity - step)) : undefined}
              more={
                !disabled && quantity < (weighed ? MAX_GRAMS : MAX_PIECES)
                  ? () => set(to(quantity + step))
                  : undefined
              }
              remove={
                quantity > step
                  ? undefined
                  : () => {
                      if (!disabled) remove();
                    }
              }
            />
          ) : (
            <button
              type="button"
              disabled={disabled}
              onClick={remove}
              aria-label={`Remove ${name}`}
              className="grid size-touch shrink-0 place-items-center rounded"
            >
              <Trash2 aria-hidden className="size-4" />
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
