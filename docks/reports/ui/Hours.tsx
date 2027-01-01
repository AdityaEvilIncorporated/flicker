import { Empty, Select } from '@flicker/ui';
import { useState } from 'react';
import type { Hours as Figures } from '../figures';
import { Bars, Hint } from './common';
import { busiest, countDays, plural, toHours, WEEKDAYS } from './model';

const DAYS = ['All days', ...WEEKDAYS].map((label, at) => ({ value: String(at), label }));

export function Hours({ data }: { data: Figures }) {
  const { source, hours } = data;
  const [weekday, setWeekday] = useState('0');
  if (source === null) {
    return (
      <Empty title="No hours to compare">Turn on Orders or Billing to see when it is busy.</Empty>
    );
  }
  if (hours.length === 0) return <Empty title="Nothing on these days" />;
  const isLong = countDays(data) >= 7;
  const bars = toHours(hours, isLong ? Number(weekday) : 0);
  const top = busiest(bars);
  const one = source === 'bills' ? 'bill' : 'order';
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-title">
            {bars.length === 0
              ? `Nothing on a ${WEEKDAYS[Number(weekday) - 1] ?? 'day'}`
              : top === undefined
                ? 'No hour stands out'
                : `Busiest from ${top}`}
          </h2>
          <Hint>
            {source === 'bills' ? 'Bills made in each hour.' : 'Orders taken in each hour.'}
          </Hint>
        </div>
        {isLong && (
          <Select
            label="Weekday"
            value={weekday}
            options={DAYS}
            onChange={setWeekday}
            className="w-40"
          />
        )}
      </div>
      {bars.length > 0 && (
        <div className="panel p-4 print:p-0">
          <Bars label={`${one}s by hour`} bars={bars} show={(many) => plural(many, one)} />
        </div>
      )}
    </div>
  );
}
