import { replacePage, useDevice, useOnline, useServer } from '@flicker/dock-sdk/ui';
import { Button, PageHeader, useToast } from '@flicker/ui';
import { useRef, useState } from 'react';
import type { CloseBody } from '../offline-bodies';
import {
  CARD,
  CountCash,
  Hint,
  OfflineNote,
  post,
  Problem,
  problemText,
  ROW,
  RupeeField,
  saveOrKeep,
  useUnsent,
  useWork,
  Waiting,
} from './common';
import {
  clockText,
  KIND,
  readRupees,
  rupees,
  SHIFT_HREF,
  shiftHref,
  SHIFTS_PATH,
  shownHere,
  type Checks,
  type Now,
} from './model';

/** Counts the drawer and closes it. What should be in it shows only after that (blind close). */
export function ClosePage() {
  const { data, error, reload } = useServer<Now>(`${SHIFTS_PATH}/now`, { live: true, keep: true });
  const device = useDevice();
  const records = useUnsent(reload);
  const toast = useToast();
  const { run, busy } = useWork();
  const [counted, setCounted] = useState<number>();
  const [typedSales, setTypedSales] = useState('');
  const [problem, setProblem] = useState<string>();
  const id = useRef(crypto.randomUUID());
  const { shift } = shownHere(data, records ?? []);
  const header = <PageHeader title="Close shift" back={SHIFT_HREF} />;
  if (!data && !shift && (error === undefined || device === undefined)) {
    return (
      <>
        {header}
        <Waiting error={error} reload={() => reload()} />
      </>
    );
  }
  if (!shift) {
    return (
      <>
        {header}
        <Hint>No shift is open at this counter.</Hint>
      </>
    );
  }
  const shiftId = shift.id;
  const asksSales = data?.knowsSales === false;
  const sales = typedSales === '' ? null : readRupees(typedSales);
  const ok = counted !== undefined && sales !== undefined;
  const close = () =>
    run(
      async () => {
        if (!ok) return;
        setProblem(undefined);
        const body: CloseBody = {
          ...{ shiftId, countedPaise: counted, salesPaise: asksSales ? sales : null },
        };
        const { countedPaise, salesPaise } = body;
        const saved = await saveOrKeep({
          ...{ device, unsent: (records?.length ?? 0) > 0 },
          send: () =>
            post<object>(`/shifts/${shiftId}/close`, id.current, { countedPaise, salesPaise }),
          keep: (here) => here.save(KIND.close, body, id.current),
        });
        toast('Shift closed');
        replacePage(saved === undefined ? SHIFT_HREF : shiftHref(shiftId));
      },
      (failure) => setProblem(problemText(failure)),
    );
  return (
    <>
      {header}
      <OfflineNote>
        Close it as usual. What should have been in the drawer shows when the internet is back.
      </OfflineNote>
      {shift.unsent !== true && <ToLookAt shiftId={shiftId} />}
      <section aria-labelledby="count" className="flex flex-col gap-3">
        <h2 id="count" className="text-title">
          Count the drawer
        </h2>
        <CountCash label="Cash in the drawer" onChange={setCounted} />
        {asksSales && (
          <RupeeField
            label="Cash sales in this shift"
            hint="From your bill book or billing machine. Leave it empty if you do not know."
            value={typedSales}
            onChange={setTypedSales}
          />
        )}
        <Problem text={problem} />
        <Button block busy={busy} disabled={!ok} onClick={() => void close()}>
          {counted === undefined ? 'Close shift' : `Close with ${rupees(counted)}`}
        </Button>
        <Hint>A closed shift cannot be changed.</Hint>
      </section>
    </>
  );
}

const hrefOf = ({ kind, id }: Checks['unpaid'][number]) =>
  kind === 'bill' ? `#/d/billing/bills/${id}` : '#/d/tables/floor';

/** What is still open. It says so, and stops nobody. */
function ToLookAt({ shiftId }: { shiftId: string }) {
  const online = useOnline();
  const { data } = useServer<Checks>(`${SHIFTS_PATH}/shifts/${shiftId}/checks`);
  if (!data || !online) return null;
  const { unpaid, unpaidTotal, holders, quiet, people } = data;
  if (unpaid.length + holders.length + quiet.length === 0) return null;
  const shown = unpaid.slice(0, 5);
  return (
    <section aria-labelledby="first" className="flex flex-col gap-2">
      <h2 id="first" className="text-title">
        Still open
      </h2>
      <ul className={CARD}>
        {shown.map((one) => (
          <li key={one.id}>
            <a href={hrefOf(one)} className={ROW}>
              <span className="min-w-0 grow truncate">
                {one.name} {one.kind === 'bill' ? 'is not paid' : 'has no bill yet'}
              </span>
              <span className="text-label-lg tabular-nums">{rupees(one.duePaise)}</span>
            </a>
          </li>
        ))}
        {unpaidTotal > shown.length && (
          <li className={ROW}>and {unpaidTotal - shown.length} more that are not paid</li>
        )}
        {holders.map((h) => (
          <li key={h.staffId}>
            <a href={SHIFT_HREF} className={ROW}>
              <span className="min-w-0 grow truncate">
                {people[h.staffId] ?? 'Somebody'} still has cash
              </span>
              <span className="text-label-lg tabular-nums">{rupees(h.heldPaise)}</span>
            </a>
          </li>
        ))}
        {quiet.map((d) => (
          <li key={d.id} className={ROW}>
            <span>
              {d.name} has been silent since {clockText(d.lastSeenAt)}. Payments on it may not be
              here yet.
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
