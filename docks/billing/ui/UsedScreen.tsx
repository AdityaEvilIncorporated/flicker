import { useServer } from '@flicker/dock-sdk/ui';
import { Empty, Select } from '@flicker/ui';
import { useState } from 'react';
import { CARD, Hint, OfflineNote, Pair, Waiting } from './common';
import { BILLING_PATH, today } from './model';
import { apartOf, gapsOf, KINDS, lastMonths, usedFile, type Gap, type Used } from './used-list';

/** What the accountant asks for: the numbers of a month, and why one is missing. */
export default function UsedScreen() {
  const [months] = useState(() => lastMonths(today()));
  const [month, setMonth] = useState(months[0]?.value ?? '');
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <OfflineNote>No internet. This list needs a connection.</OfflineNote>
      <Select label="Month" value={month} options={months} onChange={setMonth} />
      <Month key={month} month={month} />
    </div>
  );
}

function Month({ month }: { month: string }) {
  const { data, error, reload } = useServer<Used>(`${BILLING_PATH}/numbers/used?month=${month}`);
  if (!data) return <Waiting error={error} reload={reload} what="the numbers" />;
  const apart = apartOf(data);
  if (data.series.length === 0 && apart.length === 0) {
    return <Empty title="No bills in this month" />;
  }
  return (
    <>
      {data.series.map((s) => (
        <section
          key={`${s.kind} ${s.series} ${s.financialYear}`}
          aria-label={`${KINDS[s.kind]} ${s.series}/${s.financialYear}`}
          className={CARD}
        >
          <div className="flex flex-col gap-1 p-3">
            <h2 className="text-title">{KINDS[s.kind]}</h2>
            <Pair soft name="First" value={s.first} />
            <Pair soft name="Last" value={s.last} />
            <Pair name={s.kind === 'bill' ? 'Made' : 'Given'} value={s.issued} />
            {s.kind === 'bill' && <Pair name="Void" value={s.voided} />}
          </div>
          <Gaps gaps={gapsOf(s)} />
        </section>
      ))}
      {apart.length > 0 && (
        <section aria-label="Not saved yet or thrown out" className={CARD}>
          <Gaps gaps={apart} />
        </section>
      )}
      {data.wasRestored && (
        <Hint>
          The records were once put back from a backup. A missing bill may be on paper only.
        </Hint>
      )}
      <a
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(usedFile(data))}`}
        download={`bill-numbers-${month}.csv`}
        className="inline-flex min-h-touch items-center justify-center text-label-lg text-primary underline"
      >
        Download for your accountant
      </a>
    </>
  );
}

const Gaps = ({ gaps }: { gaps: readonly Gap[] }) =>
  gaps.map(({ from, to, count, why }) => (
    <div key={from} className="p-3">
      <Pair name="Missing" value={count === 1 ? from : `${from} to ${to.split('/').at(-1)}`} />
      <p className="text-caption text-on-surface-variant">{why}</p>
    </div>
  ));
