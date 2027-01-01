import { Empty } from '@flicker/ui';
import {
  CHANNEL,
  DRAWER_DAYS,
  keptPaise,
  METHOD,
  type BillSums,
  type Drawers,
  type Summary as Figures,
} from '../figures';
import { Bars, Hint, Line, Money, Part } from './common';
import { countDays, plural, rupees, toBars, today, wholeRupees } from './model';

/** One page with the whole day, or all the days together. */
export function Summary({ data }: { data: Figures }) {
  const { bills, orders, paid, drawers, drawersLeftOut } = data;
  if (!bills && !orders && !paid && !drawers && !drawersLeftOut) {
    return (
      <Empty title="Nothing to report on yet">
        Reports add up what Orders, Billing, Payments and Shifts save. None of them is on.
      </Empty>
    );
  }
  const ordered = orders?.channels.reduce((all, c) => all + c.amountPaise, 0) ?? 0;
  const count = orders?.channels.reduce((all, c) => all + c.orders, 0) ?? 0;
  const days = bills
    ? bills.days.map((d) => ({ day: d.day, paise: d.totalPaise }))
    : (orders?.days ?? []).map((d) => ({ day: d.day, paise: d.amountPaise }));
  const { by, bars } = toBars(data, days, today());
  const word = bills ? 'Billed' : 'Ordered';
  const hasBars = countDays(data) > 1 && bars.some((b) => b.value > 0);
  const others = (
    <>
      {orders && orders.channels.length > 0 && (
        <Part title="Orders" hint={bills ? 'As ordered, before discount and tax.' : undefined}>
          <dl>
            {orders.channels.map(({ channel, orders: many, amountPaise }) => (
              <Money
                key={channel}
                name={`${CHANNEL[channel]}, ${plural(many, 'order')}`}
                paise={amountPaise}
              />
            ))}
          </dl>
        </Part>
      )}
      {drawers && <CashDrawers drawers={drawers} />}
      {drawersLeftOut && (
        <Part title="Cash drawers">
          <Hint>
            Added up for at most {DRAWER_DAYS} days at once. Choose fewer days to see them.
          </Hint>
        </Part>
      )}
    </>
  );
  return (
    <>
      {(bills || orders) && (
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-display tabular-nums">
            {rupees(bills ? bills.all.totalPaise : ordered)}
          </span>
          <span className="text-on-surface-variant">
            {bills
              ? `billed on ${plural(bills.all.bills, 'bill')}`
              : `ordered in ${plural(count, 'order')}, before discount and tax`}
          </span>
        </p>
      )}
      {/* Many days make a long list, so it has a column of its own. */}
      <div className="grid items-start gap-x-12 gap-y-6 lg:grid-cols-2 print:grid-cols-2">
        <div className="flex flex-col gap-6">
          {bills && <Billed sums={bills.all} />}
          {paid && (
            <Part title="Paid by">
              <dl>
                {paid.map(({ method, paise }) => (
                  <Money key={method} name={METHOD[method]} paise={paise} />
                ))}
                <Money isSum name="Received" paise={paid.reduce((all, m) => all + m.paise, 0)} />
              </dl>
            </Part>
          )}
          {hasBars && others}
        </div>
        <div className="flex flex-col gap-6">
          {hasBars ? (
            <Part title={`${word} ${by === 'day' ? 'each day' : 'each month'}`}>
              <Bars label={`${word} by ${by}`} bars={bars} show={wholeRupees} />
            </Part>
          ) : (
            others
          )}
        </div>
      </div>
    </>
  );
}

function Billed({ sums }: { sums: BillSums }) {
  const gst = sums.cgstPaise + sums.sgstPaise;
  const { refundedPaise, chargeOffPaise, discountPaise, serviceChargePaise } = sums;
  const inIt = [
    ...(discountPaise > 0 ? [`discounts of ${rupees(discountPaise)} are already off`] : []),
    ...(serviceChargePaise > 0 ? [`service charge of ${rupees(serviceChargePaise)} is in it`] : []),
  ].join(', and ');
  return (
    <Part title="Bills">
      <dl>
        <Money name="Sales before tax" paise={sums.taxablePaise} />
        {gst !== 0 && <Money name="GST" paise={gst} />}
        {sums.vatPaise !== 0 && <Money name="VAT" paise={sums.vatPaise} />}
        {sums.roundOffPaise !== 0 && <Money name="Rounding" paise={sums.roundOffPaise} />}
        <Money isSum name="Total billed" paise={sums.totalPaise} />
        {refundedPaise > 0 && <Money name="Refunds, on credit notes" paise={-refundedPaise} />}
        {chargeOffPaise > 0 && <Money name="Service charge taken off" paise={-chargeOffPaise} />}
        {refundedPaise + chargeOffPaise > 0 && (
          <Money isSum name="Left after that" paise={keptPaise(sums)} />
        )}
      </dl>
      {inIt !== '' && (
        <p className="text-on-surface-variant">
          {`${inIt.charAt(0).toUpperCase()}${inIt.slice(1)}.`}
        </p>
      )}
    </Part>
  );
}

function CashDrawers({ drawers }: { drawers: Drawers }) {
  const { closed, differencePaise, unexplained, notCompared, pettyPaise } = drawers;
  return (
    <Part title="Cash drawers">
      <dl>
        <Line name="Shifts closed">{closed.toLocaleString('en-IN')}</Line>
        {closed > notCompared && (
          <Line name="Cash against what it should be">
            {differencePaise === 0
              ? 'Exact'
              : `${rupees(Math.abs(differencePaise))} ${differencePaise < 0 ? 'short' : 'over'}`}
          </Line>
        )}
        {unexplained > 0 && (
          <Line name="Differences without a reason">{unexplained.toLocaleString('en-IN')}</Line>
        )}
        {notCompared > 0 && (
          <Line name="Counted, with nothing to compare">{notCompared.toLocaleString('en-IN')}</Line>
        )}
        {pettyPaise !== 0 && <Money name="Petty cash paid out" paise={pettyPaise} />}
      </dl>
    </Part>
  );
}
