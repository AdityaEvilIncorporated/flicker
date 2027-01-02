import { Button, Dialog, Select, TextArea, useToast } from '@flicker/ui';
import { useState } from 'react';
import { useChange, useLoad, wordsFor } from '../api';
import { LINK, Panel, Row, Rows } from '../parts';
import type { OnlineOrder, OnlinePayments, RestaurantPay } from '../types';
import { day, paidFor, rupees } from '../words';

const REASONS: Record<string, string> = {
  insufficient_funds: 'not enough balance',
  card_declined: 'the bank declined the card',
  payment_declined: 'the bank declined it',
  card_expired: 'the card has expired',
  mandate_expired: 'the approval has expired',
  mandate_cancelled: 'the approval was turned off at the bank',
  mandate_paused: 'the approval is paused at the bank',
  no_answer: 'the payment service did not answer',
};
const reasonText = (reason: string | null) =>
  REASONS[reason ?? ''] ?? (reason === null ? 'no reason given' : reason.replaceAll('_', ' '));

/** Autopay, its limit and the next charge, for the facts on the billing page. */
export function autopayFacts(pay: RestaurantPay | undefined): [string, string][] {
  if (pay === undefined) return [];
  const { autopay, ended, orders, unapproved } = pay;
  const next = orders.find((o) => o.status === 'waiting');
  const last = orders.find((o) => o.kind === 'monthly');
  const asked: [string, string][] =
    unapproved === null
      ? []
      : [
          [
            autopay === null ? 'Autopay' : 'New approval',
            unapproved.refused
              ? `Refused ${day(unapproved.at)}: ${reasonText(unapproved.reason)}`
              : 'The bank has not confirmed it yet',
          ],
        ];
  if (autopay === null) {
    if (asked.length > 0) return asked;
    if (ended === null) return [];
    const by = ended.by === 'bank' ? 'at the bank' : 'by the owner';
    return [['Autopay', `Turned off ${by}, ${day(ended.at)}`]];
  }
  const from =
    autopay.last4 === null
      ? autopay.method === 'upi'
        ? 'UPI'
        : 'Card'
      : `${autopay.network ?? 'Card'} ending ${autopay.last4}`;
  const notes = [autopay.paused && 'paused at the bank', autopay.test && 'test'].filter(Boolean);
  return [
    ['Autopay', [from, ...notes].join(', ')],
    ['At most', `${rupees(autopay.maxPaise)} a month`],
    ...asked,
    ...(next?.chargeAt
      ? [
          [
            next.attempt > 1 ? 'Next try' : 'Next charge',
            `${rupees(next.paise)} on ${day(next.chargeAt)}`,
          ] as [string, string],
        ]
      : last?.status === 'failed'
        ? [
            ['Last charge', `Failed ${day(last.at)}: ${reasonText(last.reason)}`] as [
              string,
              string,
            ],
          ]
        : []),
  ];
}

const running = (o: OnlineOrder) => o.refunds.find((r) => r.status !== 'failed');
export const mayRefund = (o: OnlineOrder) => o.status === 'paid' && running(o) === undefined;
export function refundText(o: OnlineOrder | undefined): string {
  const refund = o && running(o);
  if (refund)
    return `${rupees(refund.paise)} ${refund.status === 'done' ? 'sent back' : 'going back'}`;
  return o !== undefined && o.refunds.length > 0 ? 'A refund failed' : '';
}

/** What is not among the recorded payments: failed charges, and money that pays for nothing. */
export function OnlineRows({
  orders,
  mayRefund: allowed,
  onRefund,
}: {
  orders: OnlineOrder[];
  mayRefund: boolean;
  onRefund: (order: OnlineOrder) => void;
}) {
  const shown = orders.filter(
    (o) =>
      o.status === 'charging' ||
      o.status === 'failed' ||
      // One rupee that only confirmed a card goes back by itself.
      (o.counted === false && (o.from !== null || o.setupPaise > 0)),
  );
  if (shown.length === 0) return null;
  return (
    <Panel title="Online, not counted">
      <Rows>
        {shown.map((o) => (
          <Row
            key={o.id}
            title={`${rupees(o.paise)}, ${
              o.status === 'charging'
                ? 'Being checked'
                : o.status === 'failed'
                  ? 'Failed'
                  : 'Paid twice'
            }`}
            text={[
              day(o.at),
              `For ${paidFor(o.setupPaise, o.from, o.to)}`,
              o.status === 'failed' && reasonText(o.reason),
              o.status === 'failed' && o.kind === 'monthly' && `Try ${o.attempt} of 3`,
              o.reference,
              refundText(o),
            ]
              .filter(Boolean)
              .join('. ')}
            end={
              allowed && mayRefund(o) ? (
                <Button
                  look="secondary"
                  aria-label={`Refund ${o.reference}`}
                  onClick={() => onRefund(o)}
                >
                  Refund
                </Button>
              ) : undefined
            }
          />
        ))}
      </Rows>
    </Panel>
  );
}

export function Refund(props: {
  id: string;
  order: OnlineOrder;
  /** When our team began the setup, if it did. */
  setupStarted: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { id, order, setupStarted, onClose, onSaved } = props;
  const [part, setPart] = useState<'all' | 'setup'>('all');
  const [why, setWhy] = useState('');
  const { busy, run } = useChange();
  const toast = useToast();
  const paise = part === 'setup' ? order.setupPaise : order.paise;
  const both = order.counted === true && order.setupPaise > 0 && order.from !== null;
  const save = () =>
    run(`restaurants/${id}/pay/${order.id}/refund`, { part, paise, reason: why.trim() }).then(
      () => {
        toast('The refund is on its way');
        onSaved();
      },
      (error: unknown) => toast(wordsFor(error), { failed: true }),
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Refund ${rupees(paise)}`}
      actions={
        <>
          <Button look="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy} disabled={why.trim().length < 5} onClick={() => void save()}>
            Send {rupees(paise)} back
          </Button>
        </>
      }
    >
      <p>
        It goes back to the card or account it came from, and cannot be undone.
        {order.counted === true &&
          (part === 'setup'
            ? ' The days stay paid, and the setup cost becomes 0.'
            : order.from !== null && ' The days it paid for are due again.')}
      </p>
      {setupStarted !== null && order.counted === true && order.setupPaise > 0 && (
        <p>
          The setup began on {day(setupStarted)}. Its cost goes back only if we cannot finish it.
        </p>
      )}
      {both && (
        <Select
          label="What to send back"
          value={part}
          options={[
            { value: 'all', label: `All of it, ${rupees(order.paise)}` },
            { value: 'setup', label: `Only the setup cost, ${rupees(order.setupPaise)}` },
          ]}
          onChange={setPart}
        />
      )}
      <TextArea
        label="Why"
        hint="At least 5 letters"
        maxLength={500}
        value={why}
        onChange={(e) => setWhy(e.target.value)}
      />
    </Dialog>
  );
}

/** On Home, only when there are any. */
export function usePaymentRows() {
  const { data } = useLoad<OnlinePayments>('pay');
  if (data === undefined) return [];
  const { failed, ended, paidTwice, failedRefunds } = data;
  const open = (r: { restaurantId: string; restaurant: string }, words: string) => (
    <a
      className={LINK}
      href={`#/restaurants/${r.restaurantId}/billing`}
      aria-label={`${words}: ${r.restaurant}`}
    >
      {words}
    </a>
  );
  return [
    ...paidTwice.map((p) => (
      <Row
        key={`twice ${p.id}`}
        title={p.restaurant}
        text={`Paid ${rupees(p.paise)} twice`}
        end={open(p, 'Refund')}
      />
    )),
    ...failedRefunds.map((r) => (
      <Row
        key={`refund ${r.orderId}`}
        title={r.restaurant}
        text={`A refund of ${rupees(r.paise)} failed`}
        end={open(r, 'Open')}
      />
    )),
    ...failed.map((f) => (
      <Row
        key={`failed ${f.restaurantId}`}
        title={f.restaurant}
        text={`${rupees(f.paise)} could not be taken in 3 tries: ${reasonText(f.reason)}`}
        end={open(f, 'Open')}
      />
    )),
    ...ended.map((e) => (
      <Row
        key={`ended ${e.restaurantId}`}
        title={e.restaurant}
        text={`Autopay turned off at the bank, ${day(e.on)}`}
        end={open(e, 'Open')}
      />
    )),
  ];
}
