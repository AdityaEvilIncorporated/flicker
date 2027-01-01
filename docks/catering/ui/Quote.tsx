import { rupees } from '@flicker/dock-sdk/counter';
import type { ReactNode } from 'react';
import { amountOf } from '../rules';
import type { VersionView } from './model';
import { dayText, guestsText } from './words';

const exact = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2 });
const withPaise = (paise: number) =>
  `${paise < 0 ? '−' : ''}₹${exact.format(Math.abs(paise) / 100)}`;

/** A name and a sum, as on a bill. */
export function Pair({
  name,
  value,
  strong = false,
}: {
  name: ReactNode;
  value: ReactNode;
  strong?: boolean;
}) {
  return (
    <p
      className={`flex justify-between gap-3 ${strong ? 'items-baseline text-title' : 'text-on-surface-variant'}`}
    >
      <span className="min-w-0 break-words">{name}</span>
      <span className={`shrink-0 ${strong ? 'figure text-headline' : ''}`}>{value}</span>
    </p>
  );
}

export type Sums = Pick<
  VersionView,
  'subtotalPaise' | 'cgstPaise' | 'sgstPaise' | 'roundOffPaise' | 'totalPaise' | 'taxClass'
>;
/** From the subtotal to the total. */
export function SumsOf({ sums }: { sums: Sums }) {
  const [, rate, inside] = /^gst_(\d+)(_incl)?$/.exec(sums.taxClass) ?? [];
  const gst = withPaise(sums.cgstPaise + sums.sgstPaise);
  const isPlain = rate === undefined && sums.roundOffPaise === 0;
  return (
    <div className="flex flex-col gap-1 px-4 py-3">
      {!isPlain && <Pair name="Subtotal" value={withPaise(sums.subtotalPaise)} />}
      {rate !== undefined && inside === undefined && <Pair name={`GST ${rate}%`} value={gst} />}
      {sums.roundOffPaise !== 0 && <Pair name="Round off" value={withPaise(sums.roundOffPaise)} />}
      <Pair strong name="Total" value={rupees(sums.totalPaise)} />
      {inside !== undefined && <Pair name={`Includes GST ${rate}%`} value={gst} />}
    </div>
  );
}

/** What is offered, the same for staff and for the customer. */
export function Quote({ quote, label }: { quote: VersionView; label: string }) {
  return (
    <section aria-label={label} className="panel divide-y divide-outline-variant">
      <ul aria-label="Dishes and services" className="divide-y divide-outline-variant">
        {quote.lines.map((line, i) => (
          <li key={i} className="flex gap-3 px-4 py-3">
            <span className="min-w-0 grow">
              <span className="block text-label-lg break-words">{line.name}</span>
              {line.note !== null && (
                <span className="block text-caption break-words">{line.note}</span>
              )}
              <span className="block text-caption text-on-surface-variant">
                {line.count === null ? guestsText(quote.guests) : line.count}
                {line.unitPaise !== null && ` × ${rupees(line.unitPaise)}`}
              </span>
            </span>
            <span className="shrink-0">
              {line.unitPaise === null ? 'Included' : rupees(amountOf(line, quote.guests))}
            </span>
          </li>
        ))}
      </ul>
      <SumsOf sums={quote} />
      <div className="flex flex-col gap-2 px-4 py-3">
        {quote.terms !== null && <p className="break-words whitespace-pre-line">{quote.terms}</p>}
        <p className="text-caption text-on-surface-variant">
          Holds until {dayText(quote.validUntil)}. This is a quote, not a bill.
        </p>
      </div>
    </section>
  );
}
