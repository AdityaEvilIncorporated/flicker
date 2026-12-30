import { Button, Field, Sheet } from '@flicker/ui';
import { MessageCircle, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { PublicMenu } from '../../client/public-menu';
import { Stepper } from './common';
import {
  findItem,
  GRAM_STEP,
  MAX_GRAMS,
  MAX_PIECES,
  money,
  orderMessage,
  whatsappAddress,
  type Line,
  type Order,
} from './order';
import { SendHere } from './SendHere';
import { tableLabel } from './table';

/**
 * The order before it goes. On WhatsApp the message is shown as it will be sent, and nothing is
 * saved by us. Where takeaway orders are taken in the app, it is sent to the restaurant here.
 */
export function OrderSheet({
  menu,
  table,
  code,
  digits,
  order,
  onQuantity,
  onClear,
  onClose,
}: {
  menu: PublicMenu;
  /** Empty when the order is to take away. */
  table: string;
  code: string;
  /** Null when the order is sent here and not on WhatsApp. */
  digits: string | null;
  order: Order;
  /** Zero takes the line out. */
  onQuantity: (line: Line, quantity: number) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [time, setTime] = useState('');
  const message = orderMessage(menu.restaurant, order, { name, time }, table);

  return (
    <Sheet
      open
      onClose={onClose}
      title={
        table
          ? `Order for ${tableLabel(table)} at ${menu.restaurant}`
          : `Takeaway order from ${menu.restaurant}`
      }
    >
      {order.gone.length > 0 && (
        <p
          role="alert"
          className="rounded-md bg-secondary-container p-3 text-on-secondary-container"
        >
          Some of what you picked is no longer available. It was left out.
        </p>
      )}
      {order.lines.length === 0 ? (
        <p>Your order is empty.</p>
      ) : (
        <>
          <ul className="divide-y divide-outline-variant">
            {order.lines.map(({ line, label, paise, quantity }) => {
              const weighed = findItem(menu, line.itemId)?.unit === 'weight';
              const step = weighed ? GRAM_STEP : 1;
              return (
                <li key={line.key} className="flex flex-col gap-1 py-2">
                  <p className="flex gap-3">
                    <span className="min-w-0 grow break-words">{label}</span>
                    <span>{money(paise)}</span>
                  </p>
                  <div className="flex items-center justify-between">
                    <Stepper
                      label={label}
                      text={weighed ? quantity : String(line.quantity)}
                      less={
                        line.quantity > step
                          ? () => onQuantity(line, line.quantity - step)
                          : undefined
                      }
                      more={
                        line.quantity < (weighed ? MAX_GRAMS : MAX_PIECES)
                          ? () => onQuantity(line, line.quantity + step)
                          : undefined
                      }
                    />
                    <button
                      type="button"
                      aria-label={`Remove ${label}`}
                      onClick={() => onQuantity(line, 0)}
                      className="grid size-touch place-items-center rounded"
                    >
                      <Trash2 aria-hidden className="size-5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          {digits === null ? (
            <SendHere menu={menu} code={code} order={order} onSent={onClear} />
          ) : (
            <>
              <Field
                label="Your name (optional)"
                value={name}
                maxLength={40}
                autoComplete="name"
                onChange={(e) => setName(e.target.value)}
              />
              {!table && (
                <Field
                  label="Pickup time (optional)"
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              )}
              <p
                data-testid="message"
                className="whitespace-pre-wrap break-words rounded-md border border-outline-variant bg-surface-low p-3"
              >
                {message}
              </p>
              <p className="text-caption text-on-surface-variant">
                {!table && 'These are takeaway prices. '}You press Send in WhatsApp, and{' '}
                {menu.restaurant} replies there.
              </p>
              <a
                href={whatsappAddress(digits, message)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-touch items-center justify-center gap-2 rounded bg-primary px-4 py-2 text-label-lg text-on-primary"
              >
                <MessageCircle aria-hidden className="size-5" />
                Open WhatsApp
              </a>
            </>
          )}
          <Button look="quiet" onClick={onClear}>
            Clear the order
          </Button>
        </>
      )}
    </Sheet>
  );
}
