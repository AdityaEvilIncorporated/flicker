import { useServer } from '@flicker/dock-sdk/ui';
import { Empty, PageHeader } from '@flicker/ui';
import { useState } from 'react';
import { DATE, Line, LIST, PAGE, Waiting } from './common';
import { HERE_HREF, lengthText, STAFF_PATH, today } from './model';

interface Hours {
  readonly staffId: string;
  readonly name: string;
  readonly minutes: number;
  readonly days: number;
  readonly open: number;
}

const openText = (open: number) =>
  open === 0 ? '' : `, ${open === 1 ? 'once' : `${open} times`} without a check-out`;

/** What to pay from: days and hours of everybody in one month. */
export function HoursPage() {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const { data, error, reload } = useServer<{ hours: Hours[] }>(
    `${STAFF_PATH}/hours?month=${month}`,
    { live: true, liveEveryMs: 5_000 },
  );
  return (
    <div className={PAGE}>
      <PageHeader title="Hours by month" back={HERE_HREF} />
      <input
        type="month"
        aria-label="Month"
        value={month}
        max={today().slice(0, 7)}
        onChange={(e) => {
          // Some browsers have no month field and give free text.
          if (/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value)) setMonth(e.target.value);
        }}
        className={`${DATE} self-start`}
      />
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : data.hours.length === 0 ? (
        <Empty title="No hours in this month" />
      ) : (
        <ul className={LIST}>
          {data.hours.map((one) => (
            <Line
              key={one.staffId}
              name={one.name}
              under={`${one.days} ${one.days === 1 ? 'day' : 'days'}${openText(one.open)}`}
              end={<span className="text-label-lg">{lengthText(one.minutes)}</span>}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
