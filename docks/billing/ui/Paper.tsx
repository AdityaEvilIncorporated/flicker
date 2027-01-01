import { COMPOSITION_NOTE } from '@flicker/money';
import type { ReactNode } from 'react';
import { Pair } from './common';
import { clockText, dayText, exact, lineText, rupees, type Bill } from './model';
import { taxLines } from '../tax-lines';

const BLOCK = 'flex flex-col gap-1 px-4 py-3';

export function Items({ bill }: { bill: Pick<Bill, 'lines'> }) {
  return (
    <ul aria-label="Items" className={BLOCK}>
      {bill.lines.map((l) => (
        <li key={l.position}>
          <Pair name={lineText(l)} value={exact(l.linePaise)} />
          {l.choices.length > 0 && (
            <p className="text-caption text-on-surface-variant">
              {l.choices.map((c) => (c.count > 1 ? `${c.count}× ${c.name}` : c.name)).join(', ')}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** From the subtotal to the total. The rows add up: tax that the prices have in them comes last. */
export function Sums({ bill, totalName = 'Total' }: { bill: Bill; totalName?: string }) {
  const { discount, serviceCharge: charge } = bill;
  const { added, included } = taxLines(bill);
  const off = charge?.takenOff ?? null;
  return (
    <>
      <div className={BLOCK}>
        <Pair soft name="Subtotal" value={exact(bill.subtotalPaise)} />
        {discount && (
          <Pair
            soft
            name={discount.type === 'percent' ? `Discount ${discount.value}%` : 'Discount'}
            value={exact(-discount.amountPaise)}
          />
        )}
        {charge && (
          <Pair
            soft
            name={
              <>
                Service charge {charge.percent}%{' '}
                <span className="text-caption">(added with your OK)</span>
              </>
            }
            value={exact(charge.amountPaise)}
          />
        )}
        {added.map((t) => (
          <Pair soft key={t.name} name={t.name} value={exact(t.paise)} />
        ))}
        {bill.roundOffPaise !== 0 && (
          <Pair soft name="Round off" value={exact(bill.roundOffPaise)} />
        )}
      </div>
      <div className={BLOCK}>
        <Pair strong name={totalName} value={rupees(bill.totalPaise)} />
        {included.map((t) => (
          <Pair soft key={t.name} name={`Prices include ${t.name}`} value={exact(t.paise)} />
        ))}
      </div>
      {off && (
        <div className={BLOCK}>
          <Pair soft name="Service charge taken off" value={exact(-off.amountPaise)} />
          <Pair strong name="To pay" value={rupees(bill.totalPaise - off.amountPaise)} />
        </div>
      )}
    </>
  );
}

export const Seller = ({ business }: Pick<Bill, 'business'>) => (
  <div className="px-4 py-3">
    <p className="text-heading">{business.name}</p>
    <p className="text-caption break-words text-on-surface-variant">
      {business.legalName}, {business.address}
      <br />
      {[business.gstin && `GSTIN ${business.gstin}`, business.fssai && `FSSAI ${business.fssai}`]
        .filter(Boolean)
        .join(', ')}
    </p>
  </div>
);

/** The guest's business, on a bill and its credit notes. */
export const BilledTo = ({ buyer }: { buyer: Bill['buyer'] | undefined }) =>
  buyer && (
    <div className="px-4 py-3">
      <p className="text-caption text-on-surface-variant">Billed to</p>
      <p className="break-words">{buyer.name}</p>
      <p className="text-caption break-words text-on-surface-variant">
        {buyer.address}
        <br />
        GSTIN {buyer.gstin}
      </p>
    </div>
  );

/** The bill as the guest gets it. */
export function Paper({ bill, children }: { bill: Bill; children?: ReactNode }) {
  return (
    <section
      aria-label={`Bill ${bill.number}`}
      className="paper divide-y divide-outline-variant pb-3 print:pb-0"
    >
      <Seller business={bill.business} />
      <div className={BLOCK}>
        <Pair
          name={
            <span className="text-label-lg">
              {bill.title.charAt(0) + bill.title.slice(1).toLowerCase()}
            </span>
          }
          value={`${dayText(bill.issuedAt)}, ${clockText(bill.issuedAt)}`}
        />
        <Pair name={bill.number} value={bill.label} />
        {bill.serviceCode && (
          <p className="text-caption text-on-surface-variant">SAC {bill.serviceCode}</p>
        )}
      </div>
      <BilledTo buyer={bill.buyer} />
      <Items bill={bill} />
      <Sums bill={bill} />
      {bill.regime === 'composition' && (
        <p className="px-4 py-3 text-caption text-on-surface-variant">{COMPOSITION_NOTE}</p>
      )}
      {children}
    </section>
  );
}
