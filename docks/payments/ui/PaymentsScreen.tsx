import { callServer, useServer } from '@flicker/dock-sdk/ui';
import { Button, Empty, PageHeader } from '@flicker/ui';
import { useState } from 'react';
import type { Method } from '../offline-bodies';
import { CARD, Pair, ROW, useWork, Waiting } from './common';
import {
  billHref,
  clockText,
  METHOD,
  METHODS,
  PAYMENTS_PATH,
  rupees,
  shortNumber,
  today,
  type Payment,
} from './model';

interface Row {
  staffId: string | null;
  method: Method;
  takenPaise: number;
  reversedPaise: number;
  returnedPaise: number;
}
const net = (rows: readonly Row[]) =>
  rows.reduce((sum, r) => sum + r.takenPaise - r.reversedPaise - r.returnedPaise, 0);

/** The day's money for whoever keeps the counter, and the bills that are not settled. */
export default function PaymentsScreen() {
  const [day, setDay] = useState(today);
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <PageHeader title="Payments" />
      <Unsettled show="open" title="Not paid" />
      <Unsettled show="over" title="Paid too much" />
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-title">{day === today() ? 'Today' : 'That day'}</h2>
        <input
          type="date"
          aria-label="Day"
          value={day}
          max={today()}
          onChange={(e) => e.target.value !== '' && setDay(e.target.value)}
          className="h-touch rounded-md border border-outline bg-surface-bright px-3 text-body-lg"
        />
      </div>
      <Day key={day} day={day} />
    </div>
  );
}

function Day({ day }: { day: string }) {
  const sums = useServer<{ rows: Row[]; people: Record<string, string> }>(
    `${PAYMENTS_PATH}/day?day=${day}`,
    { live: true, liveEveryMs: 5_000 },
  );
  if (!sums.data) return <Waiting error={sums.error} reload={() => sums.reload()} />;
  const { rows, people } = sums.data;
  if (rows.length === 0) return <Empty title="No payments on this day" />;
  const who = [...Map.groupBy(rows, (r) => r.staffId)];
  return (
    <>
      <section aria-label="By way of paying" className={`${CARD} *:p-3`}>
        {METHODS.map(([method, name]) => (
          <Pair key={method} name={name} paise={net(rows.filter((r) => r.method === method))} />
        ))}
        <Pair strong name="Total" paise={net(rows)} />
      </section>
      {who.length > 1 && (
        <section aria-labelledby="who" className="flex flex-col gap-2">
          <h2 id="who" className="text-title">
            By person
          </h2>
          <ul className={CARD}>
            {who.map(([staffId, all]) => (
              <li key={staffId} className="p-3">
                <Pair name={staffId === null ? 'Owner' : people[staffId]} paise={net(all)} />
                <p className="text-caption text-on-surface-variant">
                  {METHODS.map(([method, name]) => ({
                    name,
                    paise: net(all.filter((r) => r.method === method)),
                  }))
                    .filter((m) => m.paise !== 0)
                    .map((m) => `${m.name} ${rupees(m.paise)}`)
                    .join(' · ')}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Taken day={day} />
    </>
  );
}

interface Page {
  payments: (Payment & { number: string | null; label: string | null })[];
  people: Record<string, string>;
  next: string | null;
}

function Taken({ day }: { day: string }) {
  const path = `${PAYMENTS_PATH}/payments?day=${day}`;
  const first = useServer<Page>(path, { live: true, liveEveryMs: 5_000 });
  const [older, setOlder] = useState<Page>();
  const { run, busy } = useWork();
  if (!first.data) return <Waiting error={first.error} reload={() => first.reload()} />;
  const next = older ? older.next : first.data.next;
  const listed = new Set(first.data.payments.map((p) => p.id));
  const all = [...first.data.payments, ...(older?.payments ?? []).filter((p) => !listed.has(p.id))];
  const people = { ...older?.people, ...first.data.people };
  const more = () =>
    run(async () => {
      const page = await callServer<Page>(`${path}&after=${next}&limit=100`);
      setOlder((now) => ({
        payments: [...(now?.payments ?? []), ...page.payments],
        people: { ...now?.people, ...page.people },
        next: page.next,
      }));
    });
  return (
    <section aria-labelledby="taken" className="flex flex-col gap-2">
      <h2 id="taken" className="text-title">
        Each payment
      </h2>
      <ul className={CARD}>
        {all.map((p) => (
          <li key={p.id}>
            <a href={billHref(p.billId)} className={ROW}>
              <span className="min-w-0 grow">
                <span className="block truncate text-label-lg">
                  {p.label ?? (p.number === null ? 'Bill not here yet' : shortNumber(p.number))}
                </span>
                <span className="block text-caption text-on-surface-variant">
                  {clockText(p.at)} · {METHOD[p.method]} · {people[p.staffId]}
                  {p.reversed && ` · Taken back: ${p.reversed.reason}`}
                </span>
              </span>
              <span className={`text-label-lg ${p.reversed ? 'font-normal line-through' : ''}`}>
                {rupees(p.amountPaise)}
              </span>
            </a>
          </li>
        ))}
      </ul>
      {next !== null && (
        <Button look="secondary" busy={busy} onClick={() => void more()}>
          Show older payments
        </Button>
      )}
    </section>
  );
}

interface OpenBill {
  id: string;
  billId: string;
  number: string;
  label: string | null;
  issuedAt: string;
  owedPaise: number;
  paidPaise: number;
}

/** Nothing at all when there are none. */
function Unsettled({ show, title }: { show: 'open' | 'over'; title: string }) {
  const [limit, setLimit] = useState(5);
  const { data } = useServer<{ bills: OpenBill[]; total: number; totalPaise: number }>(
    `${PAYMENTS_PATH}/bills?show=${show}&limit=${limit}`,
    { live: true, liveEveryMs: 5_000 },
  );
  if (!data || data.total === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h2 className="flex justify-between gap-3 text-title">
        <span>{title}</span>
        <span>{rupees(data.totalPaise)}</span>
      </h2>
      <ul className={CARD}>
        {data.bills.map((b) => (
          <li key={b.id}>
            <a href={billHref(b.billId)} className={ROW}>
              <span className="min-w-0 grow">
                <span className="block truncate text-label-lg">
                  {b.label ?? shortNumber(b.number)}
                </span>
                <span className="block text-caption text-on-surface-variant">
                  {shortNumber(b.number)} ·{' '}
                  {b.issuedAt.slice(0, 10) === today()
                    ? ''
                    : `${b.issuedAt.slice(8, 10)}/${b.issuedAt.slice(5, 7)}, `}
                  {clockText(b.issuedAt)}
                </span>
              </span>
              <span className="text-label-lg">{rupees(Math.abs(b.owedPaise - b.paidPaise))}</span>
            </a>
          </li>
        ))}
      </ul>
      {data.total > data.bills.length && limit < 200 && (
        <Button look="secondary" onClick={() => setLimit(200)}>
          Show all {data.total}
        </Button>
      )}
    </section>
  );
}
