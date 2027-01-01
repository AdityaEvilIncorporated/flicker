import { deviceProblem, isNoAnswer, useDevice, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Sheet } from '@flicker/ui';
import { useRef, useState } from 'react';
import type { PaidMethod } from '../../offline-bodies';
import {
  PaidOnBill,
  usePaidOnBill,
  ANSWER_MS,
  CARD,
  Pills,
  problemText,
  refusalOf,
  sendPaid,
  useRemember,
  useSave,
} from './common';
import { itemsText, METHODS, pieces, rupees } from './model';
import { isStopped, type ShownOrder } from './unsent';

interface Owed {
  orderId: string;
  items: number;
  totalPaise: number;
  duePaise: number;
  unsent: boolean;
}

/** `onBill`: guests pay their bill, so only practice orders are marked here. */
const owedOn = (orders: readonly ShownOrder[], onBill: boolean): Owed[] =>
  orders
    .filter(
      (o) =>
        (!onBill || o.practice) &&
        !o.markedPaid &&
        o.stage !== 'draft' &&
        o.stage !== 'cancelled' &&
        !isStopped(o),
    )
    .map((o) => ({
      orderId: o.orderId,
      items: pieces(o.lines.filter((l) => !l.cancelled)),
      totalPaise: o.totalPaise,
      duePaise: o.totalPaise - o.markedPaidPaise,
      unsent: o.unsent,
    }))
    .filter((o) => o.duePaise > 0);
const sumOf = (owed: readonly Owed[]) => owed.reduce((sum, o) => sum + o.duePaise, 0);

/** Marks everything a table still has to pay, in one step. */
export function Settle({ orders, reload }: { orders: readonly ShownOrder[]; reload: () => void }) {
  const { can, canFinish } = useSignedIn();
  const device = useDevice();
  const onBill = usePaidOnBill();
  const remember = useRemember();
  const { run, busy } = useSave();
  // As it was when asked: the sum must not change under the finger.
  const [asked, setAsked] = useState<Owed[]>();
  const [method, setMethod] = useState<PaidMethod>();
  const [problem, setProblem] = useState<string>();
  /** One id for each payment of an order, also when it is tried again, so it counts once. */
  const marks = useRef(new Map<string, string>());

  const owed = owedOn(orders, onBill);
  if (onBill && owed.length === 0 && !asked) {
    return owedOn(orders, false).length > 0 ? <PaidOnBill /> : null;
  }
  if (!can('payments.collect') || !canFinish('orders') || (owed.length === 0 && !asked)) {
    return null;
  }

  const settle = (all: readonly Owed[], how: PaidMethod) =>
    run(async () => {
      setProblem(undefined);
      const paid = all.map(({ orderId, totalPaise, duePaise }) => {
        const key = `${orderId} ${totalPaise} ${duePaise}`;
        const markId = marks.current.get(key) ?? crypto.randomUUID();
        marks.current.set(key, markId);
        return { orderId, markId, totalPaise, duePaise };
      });
      let here = false;
      try {
        // What is on the device already goes first, or the server would not know the order yet.
        here = device !== undefined && (!device.online() || all.some((o) => o.unsent));
        if (!here) {
          try {
            const answer = await sendPaid(
              {
                method: how,
                orders: paid.map(({ orderId, markId, totalPaise }) => ({
                  orderId,
                  markId,
                  totalPaise,
                })),
              },
              device ? ANSWER_MS : undefined,
            );
            for (const order of answer.orders) await remember(order);
          } catch (error) {
            if (!device || !isNoAnswer(error)) throw error;
            here = true;
          }
        }
        if (here) {
          for (const { orderId, markId, duePaise } of paid) {
            const body = { orderId, amountPaise: duePaise, method: how };
            await device?.save('orders.order.mark_paid', body, markId);
          }
        }
        setAsked(undefined);
      } catch (error) {
        setProblem(here ? deviceProblem(error) : problemText(error));
        // The sums on the sheet are old now. The table shows the new ones.
        if (refusalOf(error)) setAsked(undefined);
      }
      reload();
    });

  return (
    <>
      {problem !== undefined && !asked && owed.length > 0 && (
        <p role="alert" className="text-error">
          {problem}
        </p>
      )}
      {owed.length > 0 && (
        <Button
          shortcut="p"
          look="secondary"
          onClick={() => {
            setProblem(undefined);
            setMethod(undefined);
            setAsked(owed);
          }}
        >
          Mark {rupees(sumOf(owed))} as paid
        </Button>
      )}
      <Sheet
        open={asked !== undefined}
        onClose={() => setAsked(undefined)}
        title={`Take ${rupees(sumOf(asked ?? []))}?`}
        actions={
          <Button
            block
            shortcut="Control+Enter"
            busy={busy}
            disabled={method === undefined}
            onClick={() => asked && method && void settle(asked, method)}
          >
            {method === undefined ? 'Choose how it was paid' : 'Mark as paid'}
          </Button>
        }
      >
        <ul aria-label="Not paid" className={CARD}>
          {asked?.map((o) => (
            <li key={o.orderId} className="flex justify-between gap-3 px-4 py-3">
              <span>
                {itemsText(o.items)}
                {o.duePaise !== o.totalPaise && ', the rest'}
              </span>
              <span>{rupees(o.duePaise)}</span>
            </li>
          ))}
        </ul>
        <Pills label="Paid by" value={method} options={METHODS} onChange={setMethod} />
        <p className="text-on-surface-variant">
          Before any added tax. Do this once you have the money. It cannot be undone.
        </p>
        {problem !== undefined && (
          <p role="alert" className="text-error">
            {problem}
          </p>
        )}
      </Sheet>
    </>
  );
}
