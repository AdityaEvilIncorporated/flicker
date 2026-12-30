import { useDevice, useSignedIn, type PartProps } from '@flicker/dock-sdk/ui';
import type { PartyToBill } from '@flicker/schemas';
import { Button } from '@flicker/ui';
import { useMemo } from 'react';
import { MAX_BILL_LINES, MAX_ORDERS } from '../calc';
import { CARD, Hint, ROW } from './common';
import { useBilled, useMine } from './data';
import { putParty, type Tapped } from './handover';
import { billHref, itemsText, leftText, makeHref, pieces, shortNumber } from './model';

const MAX_ORDERS_ASKED = 100;

/** The first orders of a party that fit on one bill, and how many are left for another. */
function forOneBill(party: PartyToBill, more: number): Tapped {
  let lines = 0;
  const end = party.orders.findIndex(
    (o, i) => i >= MAX_ORDERS || (lines += o.lines.length) > MAX_BILL_LINES,
  );
  const orders = end < 0 ? party.orders : party.orders.slice(0, Math.max(end, 1));
  return { ...party, orders, left: party.orders.length - orders.length + more };
}

function readParties(text: string | undefined): PartyToBill[] {
  try {
    return JSON.parse(text ?? '[]') as PartyToBill[];
  } catch {
    return [];
  }
}

/**
 * What Orders has open, on the bills screen, on a table and on an order. Orders puts it here through
 * a slot, so that neither imports the other.
 */
export default function ToBill({ context }: PartProps) {
  const parties = useMemo(() => readParties(context['parties']), [context]);
  const look = context['look'] ?? 'list';
  if (parties.length === 0) return look === 'list' ? <Hint>Nothing to bill.</Hint> : null;
  return <Parties parties={parties} look={look} />;
}

function Parties({ parties, look }: { parties: readonly PartyToBill[]; look: string }) {
  const { can } = useSignedIn();
  const device = useDevice();
  // Asked for here too, so that a till that only ever took orders can bill without internet.
  useMine();
  const ids = parties.flatMap((p) => p.orders.map((o) => o.orderId)).slice(0, MAX_ORDERS_ASKED);
  const { billed, known } = useBilled(ids);
  const mayMake = can('bills.issue') && device !== undefined;
  if (!known) return look === 'list' ? <Hint>Looking what is billed already.</Hint> : null;

  const open = parties.flatMap((party) => {
    const orders = party.orders
      .filter((o) => ids.includes(o.orderId))
      .map((o) => ({ ...o, lines: o.lines.filter((l) => !billed.has(l.lineId)) }))
      .filter((o) => o.lines.length > 0);
    const unasked = party.orders.filter((o) => !ids.includes(o.orderId)).length;
    return orders.length > 0 ? [forOneBill({ ...party, orders }, unasked)] : [];
  });
  const make = (party: Tapped) => {
    putParty(party);
    window.location.hash = makeHref(
      party.orders.map((o) => o.orderId),
      party.label,
    );
  };

  if (look === 'list') {
    if (open.length === 0) return <Hint>Nothing to bill.</Hint>;
    return (
      <>
        <ul aria-label="To bill" className={CARD}>
          {open.map((party) => (
            <li key={party.orders[0]?.orderId} className={ROW}>
              <span className="min-w-0 grow">
                <span className="block truncate text-label-lg">{party.label}</span>
                <span className="block text-caption text-on-surface-variant">
                  {itemsText(pieces(party.orders.flatMap((o) => o.lines)))}
                </span>
                {party.left > 0 && (
                  <span className="block text-caption">
                    {leftText(party.orders.length, party.left)}
                  </span>
                )}
              </span>
              {mayMake && (
                <Button onClick={() => make(party)} aria-label={`Make bill for ${party.label}`}>
                  Make bill
                </Button>
              )}
            </li>
          ))}
        </ul>
        {!mayMake && can('bills.issue') && (
          <Hint>Bills are made on a shared device of the restaurant.</Hint>
        )}
      </>
    );
  }

  const bills = new Map(
    parties
      .flatMap((p) => p.orders.flatMap((o) => o.lines))
      .flatMap((l) => {
        const on = billed.get(l.lineId);
        return on ? [[on.billId, on.number] as const] : [];
      }),
  );
  const [party] = open;
  return (
    <>
      {[...bills].map(([billId, number]) => (
        <a
          key={billId}
          href={billHref(billId)}
          className={`${ROW} rounded-md border border-outline-variant bg-surface-bright text-primary`}
        >
          Bill {shortNumber(number)}
        </a>
      ))}
      {party && mayMake && party.left > 0 && (
        <Hint>{leftText(party.orders.length, party.left)}</Hint>
      )}
      {party && mayMake && (
        <Button look="secondary" onClick={() => make(party)}>
          {bills.size > 0 ? 'Make bill for the rest' : 'Make bill'}
        </Button>
      )}
    </>
  );
}
