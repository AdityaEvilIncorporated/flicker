import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, Field, PageHeader, useToast } from '@flicker/ui';
import { useState } from 'react';
import { shareTips, type TipWay } from '../rules';
import {
  DATE,
  Hint,
  LIST,
  OfflineNote,
  PAGE,
  Pick,
  post,
  Problem,
  problemText,
  useRecordId,
  useWork,
  Waiting,
} from './common';
import { dayText, lengthText, readRupees, rupees, STAFF_PATH, today } from './model';

interface Worked {
  readonly id: string;
  readonly name: string;
  /** Null for who was not there. */
  readonly minutes: number | null;
  readonly open: number;
}
interface Tips {
  readonly tip: {
    readonly id: string;
    readonly upiPaise: number;
    readonly cashPaise: number;
    readonly way: TipWay;
    readonly shares: readonly { readonly staffId: string; readonly amountPaise: number }[];
  } | null;
  readonly people: readonly Worked[];
}

/** The tips of one day, typed in and shared out. Nothing is paid from here. */
export default function TipsScreen({ canChange }: ScreenProps) {
  const [day, setDay] = useState(today);
  const { data, error, loadedAt, reload } = useServer<Tips>(`${STAFF_PATH}/tips?day=${day}`, {
    ...{ live: true, liveEveryMs: 3_000 },
  });
  return (
    <div className={PAGE}>
      <PageHeader title="Tips" />
      <input
        type="date"
        aria-label="Day"
        value={day}
        max={today()}
        onChange={(e) => e.target.value !== '' && setDay(e.target.value)}
        className={`${DATE} self-start`}
      />
      <OfflineNote since={loadedAt}>Tips cannot be shared without internet.</OfflineNote>
      {data ? (
        // Saved by somebody else in the meantime: begin again from what they saved.
        <Split
          key={`${day} ${data.tip?.id}`}
          day={day}
          {...data}
          canChange={canChange}
          onSaved={() => reload()}
        />
      ) : (
        <Waiting error={error} reload={() => reload()} />
      )}
    </div>
  );
}

const typed = (paise: number | undefined) => (paise ? rupees(paise).replaceAll(/[₹,]/g, '') : '');

function Split({
  day,
  tip,
  people,
  canChange,
  onSaved,
}: Tips & { day: string; canChange: boolean; onSaved: () => void }) {
  const [upi, setUpi] = useState(() => typed(tip?.upiPaise));
  const [cash, setCash] = useState(() => typed(tip?.cashPaise));
  const [way, setWay] = useState<TipWay>(tip?.way ?? 'equal');
  const [touched, setTouched] = useState<Readonly<Record<string, boolean>>>({});
  const [problem, setProblem] = useState<string>();
  const toast = useToast();
  const { run, busy } = useWork();
  const recordId = useRecordId();

  const before = tip && new Set(tip.shares.map((one) => one.staffId));
  const isIn = ({ id, minutes }: Worked) =>
    touched[id] ?? (before ? before.has(id) : minutes !== null);
  // Who worked comes first. The others can still be added, such as the dishwasher without a phone.
  const sorted = people.toSorted((a, b) => Number(b.minutes !== null) - Number(a.minutes !== null));
  const chosen = sorted.filter(isIn);
  const [upiPaise, cashPaise] = [readRupees(upi), readRupees(cash)];
  const total = (upiPaise ?? 0) + (cashPaise ?? 0);
  const parts = shareTips(
    total,
    way,
    chosen.map((one) => one.minutes ?? 0),
  );
  const partOf = new Map(chosen.map((one, i) => [one.id, parts?.[i]]));
  const still = chosen.filter((one) => one.open > 0);
  const shares = chosen.map((one) => ({ staffId: one.id, amountPaise: partOf.get(one.id) ?? 0 }));
  const isChanged =
    !tip ||
    tip.upiPaise !== upiPaise ||
    tip.cashPaise !== cashPaise ||
    tip.way !== way ||
    tip.shares.length !== shares.length ||
    shares.some(
      (one) =>
        tip.shares.find((old) => old.staffId === one.staffId)?.amountPaise !== one.amountPaise,
    );
  const isReady = upiPaise !== undefined && cashPaise !== undefined && total > 0 && parts;

  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = { day, upiPaise, cashPaise, way, shares, replaces: tip?.id ?? null };
        await post('/tips', recordId(body), body);
        toast('Split saved');
        onSaved();
      },
      (error) => {
        setProblem(problemText(error));
        onSaved();
      },
    );
  const wrong = (paise: number | undefined) =>
    paise === undefined ? 'Check the amount' : undefined;
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field
          label="Tips by UPI"
          prefix="₹"
          inputMode="decimal"
          autoComplete="off"
          maxLength={10}
          value={upi}
          error={wrong(upiPaise)}
          onChange={(e) => setUpi(e.target.value)}
        />
        <Field
          label="Tips in cash"
          prefix="₹"
          inputMode="decimal"
          autoComplete="off"
          maxLength={10}
          value={cash}
          error={wrong(cashPaise)}
          onChange={(e) => setCash(e.target.value)}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="figure text-[2.25rem] leading-none" aria-live="polite">
          {rupees(total)}
        </p>
        <Pick<TipWay>
          label="How to share"
          value={way}
          options={[
            { value: 'equal', label: 'Equally' },
            { value: 'hours', label: 'By hours' },
          ]}
          onChange={setWay}
        />
      </div>
      {way === 'hours' && still.length > 0 && (
        <Hint>
          {still.map((one) => one.name).join(', ')} {still.length === 1 ? 'has' : 'have'} not
          checked out, so that time does not count yet.
        </Hint>
      )}
      <ul className={LIST} aria-label="Shares">
        {sorted.map((one) => (
          <li key={one.id} className="flex items-center gap-3 px-4 py-1">
            <Checkbox
              className="min-w-0 grow"
              label={one.name}
              hint={
                one.minutes === null
                  ? `Not checked in ${dayText(day) === 'Today' ? 'today' : 'that day'}`
                  : one.minutes === 0 && one.open > 0
                    ? 'Here now'
                    : lengthText(one.minutes)
              }
              checked={isIn(one)}
              disabled={!canChange}
              onChange={(on) => setTouched({ ...touched, [one.id]: on })}
            />
            {total > 0 && partOf.get(one.id) !== undefined && (
              <span className="shrink-0 text-label-lg">{rupees(partOf.get(one.id) ?? 0)}</span>
            )}
          </li>
        ))}
      </ul>
      {chosen.length > 0 && parts === undefined && (
        <Hint>Nobody chosen has any hours on this day. Share equally instead.</Hint>
      )}
      <Problem text={problem} />
      {canChange &&
        (isChanged ? (
          <Button block disabled={!isReady} busy={busy} onClick={() => void save()}>
            {tip ? 'Save new split' : 'Save split'}
          </Button>
        ) : (
          <p role="status">Saved. Each person sees their own share.</p>
        ))}
    </>
  );
}
