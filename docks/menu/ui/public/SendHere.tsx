import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import { Button, Field } from '@flicker/ui';
import { useState } from 'react';
import type { PublicMenu } from '../../client/public-menu';
import { ordersAreOff } from './load';
import { findItem, type Order } from './order';
import { tries } from './tries';

const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });

const REFUSALS: Record<string, string> = {
  app_off:
    'This page no longer takes orders. If you already sent this order, ask them before ordering again.',
  replaced: 'You changed this order and sent it again already. Reload this page.',
  total_changed: 'A price has changed. Reload this page and check your order.',
  items_refused: 'Something in your order is no longer available. Reload this page.',
  menu_is_off: 'Orders cannot be taken just now. Please ask at the counter.',
  wrong_time: 'Pick a time that is still to come.',
  too_many: 'Orders are waiting for an answer. Please call or ask at the counter.',
};

interface Form {
  name: string;
  phone: string;
  time: string;
  /** The same order tried again has the same ids, so it is never taken twice. */
  tried?: { for: string; id: string; lineIds: string[] } | undefined;
}
const EMPTY: Form = { name: '', phone: '', time: '' };

/**
 * What was typed and tried, for each restaurant, while the page is open. The order sheet closes when
 * the server stops answering, and an order sent again after it comes back must still be the same one.
 */
const forms = new Map<string, Form>();

/**
 * An order was sent and no clear answer came, so the restaurant may have it. Until it is answered,
 * it is not offered on WhatsApp, whatever has been chosen since.
 */
export const unanswered = (code: string) => tries.of(code).length > 0;

const statusHref = (code: string, status: string) =>
  `#/d/orders/view/${encodeURIComponent(code)}/${status}`;

interface Refusal {
  reason?: string;
  status?: string;
}

/**
 * A takeaway order sent to the restaurant's own screens. It is asked for by address: no dock
 * imports another. The restaurant must accept it, and the diner watches that on its status page.
 */
export function SendHere({
  menu,
  code,
  order,
  onSent,
}: {
  menu: PublicMenu;
  code: string;
  order: Order;
  onSent: () => void;
}) {
  const [form, setForm] = useState(() => forms.get(code) ?? EMPTY);
  const { name, phone, time } = form;
  const change = (part: Partial<Form>) => {
    const next = { ...(forms.get(code) ?? EMPTY), ...part };
    forms.set(code, next);
    setForm(next);
  };
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** The status page of an earlier try, which the restaurant turned out to have. */
  const [first, setFirst] = useState<string>();
  const ready = name.trim() !== '' && phone.replace(/\D/g, '').length >= 10;

  async function send() {
    // Times are the restaurant's, in India, whatever this phone's clock zone is.
    const pickupAt =
      time === '' ? null : new Date(`${day.format(new Date())}T${time}:00+05:30`).toISOString();
    const content = JSON.stringify([order.lines.map((l) => l.line), name, phone, time]);
    // They have seen that the first one arrived, and want this one as well.
    if (first !== undefined) tries.clear(code);
    let tried = first === undefined ? forms.get(code)?.tried : undefined;
    if (tried?.for !== content) {
      tried = {
        for: content,
        id: crypto.randomUUID(),
        lineIds: order.lines.map(() => crypto.randomUUID()),
      };
      change({ tried });
    }
    const { id, lineIds } = tried;
    // Only one of these is ever saved, whichever reaches the server first.
    const replaces = tries.of(code).filter((t) => t !== id);
    tries.add(code, id);
    setBusy(true);
    setProblem(undefined);
    setFirst(undefined);
    try {
      const { visitId } = await callServer<{ visitId: string }>('/api/visits', {
        method: 'POST',
        body: { code },
        quiet: true,
      });
      const { status } = await callServer<{ status: string }>(
        `/api/visits/${encodeURIComponent(visitId)}/docks/orders/preorders`,
        {
          method: 'POST',
          recordId: id,
          quiet: true,
          body: {
            id,
            name: name.trim(),
            phone: phone.trim(),
            pickupAt,
            totalPaise: order.totalPaise,
            ...(replaces.length > 0 ? { replaces } : {}),
            lines: order.lines.map(({ line }, i) => ({
              lineId: lineIds[i],
              itemId: line.itemId,
              variantId: line.variantId,
              choices: line.choices.map(([choiceId, count]) => ({ choiceId, count })),
              amount:
                findItem(menu, line.itemId)?.unit === 'weight'
                  ? { unit: 'gram', grams: line.quantity }
                  : { unit: 'piece', count: line.quantity },
              note: null,
            })),
          },
        },
      );
      forms.delete(code);
      tries.clear(code);
      onSent();
      window.location.hash = statusHref(code, status);
    } catch (error) {
      const { reason, status }: Refusal =
        (error instanceof ServerError
          ? (error.body as { refusal?: Refusal } | undefined)?.refusal
          : undefined) ?? {};
      const badNumber = error instanceof ServerError && error.status === 400;
      // A clear no: this try was not taken. One before it may still be without an answer.
      if (reason !== undefined || badNumber) {
        change({ tried: undefined });
        tries.drop(code, id);
      }
      // The server looked for the earlier ones first, and takes no more of them now.
      if (reason === 'app_off') tries.clear(code);
      if (reason === 'already_here' && status !== undefined) {
        setFirst(status);
        return;
      }
      const refused = error instanceof ServerError && [403, 404].includes(error.status);
      if (refused && (await ordersAreOff(code))) {
        change({ tried: undefined });
        tries.clear(code);
        setProblem(
          'The restaurant no longer takes orders on this page. Reload it to see how to order. If you sent this order before, ask them first.',
        );
        return;
      }
      setProblem(
        (reason && REFUSALS[reason]) ??
          (badNumber
            ? 'Check your mobile number.'
            : 'No answer. Check your internet and try again here: it will not be taken twice.'),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Field
        label="Your name"
        value={name}
        maxLength={40}
        autoComplete="name"
        onChange={(e) => change({ name: e.target.value })}
      />
      <Field
        label="Mobile number"
        type="tel"
        inputMode="tel"
        value={phone}
        maxLength={20}
        autoComplete="tel"
        onChange={(e) => change({ phone: e.target.value })}
      />
      <Field
        label="Pickup time (optional)"
        type="time"
        value={time}
        onChange={(e) => change({ time: e.target.value })}
      />
      <p className="text-caption text-on-surface-variant">
        These are takeaway prices. You pay {menu.restaurant} when you collect. It saves your name
        and number in its customer list.
      </p>
      {problem && (
        <p
          role="alert"
          className="rounded-md border border-error bg-error-container p-3 text-on-error-container"
        >
          {problem}
        </p>
      )}
      {first !== undefined && (
        <div role="alert" className="rounded-md border border-outline-variant bg-surface-low p-3">
          <p>
            The restaurant already has the order you sent before, so this one was not sent. To
            change that order, call or ask at the counter.
          </p>
          <a
            href={statusHref(code, first)}
            onClick={() => tries.clear(code)}
            className="flex min-h-touch items-center text-primary underline"
          >
            See that order
          </a>
        </div>
      )}
      <Button
        look={first === undefined ? 'primary' : 'secondary'}
        busy={busy}
        disabled={!ready || order.lines.length === 0}
        onClick={() => void send()}
      >
        {first === undefined ? 'Send order' : 'Send this as a second order'}
      </Button>
    </>
  );
}
