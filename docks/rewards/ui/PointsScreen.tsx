import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import {
  CARD,
  dayInWords,
  Hint,
  NeedsInternet,
  Problem,
  readRupees,
  rupees,
  useWork,
  Waiting,
  wholeNumber,
} from '@flicker/dock-sdk/counter';
import { Button, Field, Select, Toggle, useToast } from '@flicker/ui';
import { useState } from 'react';
import { lastDayOf, pointsFor } from '../rules';
import { Limit } from './Limit';
import { PATH, type ShownRules } from './model';
import { REASONS } from './reasons';
import { pointsText } from './words';

export default function PointsScreen({ canChange }: ScreenProps) {
  const { data, error, reload } = useServer<{ rules: ShownRules | null }>(`${PATH}/points`);
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <NeedsInternet>No internet. Changing the rules needs a connection.</NeedsInternet>
      {data ? (
        <Form key={data.rules?.rulesId} rules={data.rules} canChange={canChange} reload={reload} />
      ) : (
        <Waiting error={error} reload={reload} what="the rules" />
      )}
    </div>
  );
}

const ENDS = [
  { value: 'months', label: 'After some months' },
  { value: 'date', label: 'On the same day each year' },
  { value: 'never', label: 'Never' },
] as const;
type Ends = (typeof ENDS)[number]['value'];
const MONTHS = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1).padStart(2, '0'),
  label: new Date(2000, i, 1).toLocaleString('en-IN', { month: 'long' }),
}));
const DAYS = Array.from({ length: 31 }, (_, i) => ({
  value: String(i + 1).padStart(2, '0'),
  label: String(i + 1),
}));
interface LevelText {
  readonly name: string;
  readonly from: string;
  readonly times: string;
}
/** `1.5` times the points, as whole percent. */
function readTimes(text: string): number | undefined {
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(text.trim())) return undefined;
  const percent = Math.round(Number(text) * 100);
  return percent >= 100 && percent <= 1000 ? percent : undefined;
}

/** What the example is worked out for. */
const BILL = 50_000;

function Form({
  rules,
  canChange,
  reload,
}: {
  rules: ShownRules | null;
  canChange: boolean;
  reload: () => void;
}) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  const [form, setForm] = useState({
    active: rules?.active ?? true,
    earn: String((rules?.earnPaise ?? 1_000) / 100),
    worth: ((rules?.pointPaise ?? 50) / 100).toFixed(2),
    ends: (rules?.ends.kind ?? 'months') as Ends,
    months: rules?.ends.kind === 'months' ? String(rules.ends.months) : '12',
    month: rules?.ends.kind === 'date' ? rules.ends.date.slice(0, 2) : '03',
    day: rules?.ends.kind === 'date' ? rules.ends.date.slice(3) : '31',
    hasLeast: (rules?.leastPoints ?? 1) > 1,
    least: String(rules && rules.leastPoints > 1 ? rules.leastPoints : 50),
    hasMost: (rules?.mostPercent ?? 100) < 100,
    most: String(rules && rules.mostPercent < 100 ? rules.mostPercent : 50),
    levels: (rules?.levels ?? []).map((l): LevelText => ({
      name: l.name,
      from: String(l.fromPoints),
      times: String(l.percent / 100),
    })),
  });
  const set = (changes: Partial<typeof form>) => {
    setForm({ ...form, ...changes });
    // Other rules are another change.
    setId(crypto.randomUUID());
  };
  const setLevel = (at: number, changes: Partial<LevelText>) =>
    set({ levels: form.levels.map((l, i) => (i === at ? { ...l, ...changes } : l)) });

  const earnPaise = readRupees(form.earn);
  const pointPaise = readRupees(form.worth);
  const months = wholeNumber(form.months, 1, 60);
  const least = form.hasLeast ? wholeNumber(form.least, 1, 1_000_000) : 1;
  const most = form.hasMost ? wholeNumber(form.most, 1, 100) : 100;
  const levels = form.levels.map((l) => ({
    name: l.name.trim(),
    fromPoints: wholeNumber(l.from, 1, 10_000_000),
    percent: readTimes(l.times),
  }));
  const levelsOk = levels.every(
    (l, i) =>
      l.name !== '' &&
      l.percent !== undefined &&
      l.fromPoints !== undefined &&
      l.fromPoints > (levels[i - 1]?.fromPoints ?? 0),
  );
  const isDay =
    new Date(Date.UTC(2001, Number(form.month) - 1, Number(form.day))).getUTCDate() ===
    Number(form.day);
  const earnOk = earnPaise !== undefined && earnPaise >= 100 && earnPaise <= 10_000_000;
  const worthOk = pointPaise !== undefined && pointPaise >= 1 && pointPaise <= 100_000;
  const ok =
    earnOk &&
    worthOk &&
    (form.ends !== 'months' || months !== undefined) &&
    (form.ends !== 'date' || isDay) &&
    least !== undefined &&
    most !== undefined &&
    levelsOk;
  const off = !canChange || !online || busy;
  const ends =
    form.ends === 'months'
      ? { kind: form.ends, months }
      : form.ends === 'date'
        ? { kind: form.ends, date: `${form.month}-${form.day}` }
        : { kind: form.ends };
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const lastDay = ok
    ? lastDayOf(
        {
          ends: form.ends,
          endMonths: months ?? null,
          endDate: `${form.month}-${form.day}`,
        },
        today,
      )
    : null;
  const example = earnOk ? pointsFor(BILL, { earnPaise, percent: 100 }) : 0;

  const save = () =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/points`, {
        method: 'POST',
        body: {
          id,
          active: form.active,
          earnPaise,
          pointPaise,
          leastPoints: least,
          mostPercent: most,
          ends,
          levels,
        },
      });
      toast('Saved');
      setId(crypto.randomUUID());
      reload();
    }, setProblem);

  return (
    <>
      <p className="text-title">
        {ok
          ? `A bill of ${rupees(BILL)} brings ${pointsText(example)}, worth ${rupees(example * pointPaise)}.`
          : 'Fill in the rules to see what a bill brings.'}
      </p>
      <div className="grid grid-cols-2 items-start gap-3">
        <Field
          label="1 point for each"
          prefix="₹"
          inputMode="decimal"
          autoComplete="off"
          maxLength={9}
          value={form.earn}
          disabled={off}
          error={earnOk ? undefined : 'From ₹1'}
          onChange={(e) => set({ earn: e.target.value })}
        />
        <Field
          label="1 point is worth"
          prefix="₹"
          inputMode="decimal"
          autoComplete="off"
          maxLength={7}
          value={form.worth}
          disabled={off}
          error={worthOk ? undefined : 'From ₹0.01'}
          onChange={(e) => set({ worth: e.target.value })}
        />
      </div>
      <Select
        label="Points end"
        value={form.ends}
        options={ENDS}
        disabled={off}
        onChange={(next) => set({ ends: next })}
      />
      {form.ends === 'months' && (
        <Field
          label="Months after the bill"
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          value={form.months}
          disabled={off}
          error={months === undefined ? 'Type a number from 1 to 60.' : undefined}
          onChange={(e) => set({ months: e.target.value })}
        />
      )}
      {form.ends === 'date' && (
        <div className="grid grid-cols-2 gap-3">
          <Select
            label="Day"
            value={form.day}
            options={DAYS}
            disabled={off}
            onChange={(day) => set({ day })}
          />
          <Select
            label="Month"
            value={form.month}
            options={MONTHS}
            disabled={off}
            onChange={(month) => set({ month })}
          />
        </div>
      )}
      {form.ends === 'date' && !isDay && <Problem text="There is no such day each year." />}
      <Hint>
        {lastDay !== null && `Points of today can be used until ${dayInWords(lastDay)}. `}
        Points that guests have already keep the day they were shown.
      </Hint>

      <div className={CARD}>
        <div className="px-3">
          <Toggle
            label="Give points"
            hint="Switched off, points can still be used."
            checked={form.active}
            disabled={off}
            onChange={(active) => set({ active })}
          />
        </div>
        <Limit
          label="Use only from some points"
          on={form.hasLeast}
          disabled={off}
          onChange={(hasLeast) => set({ hasLeast })}
        >
          <Field
            label="Fewest points to use"
            inputMode="numeric"
            autoComplete="off"
            maxLength={7}
            value={form.least}
            disabled={off}
            error={least === undefined ? 'Type a whole number.' : undefined}
            onChange={(e) => set({ least: e.target.value })}
          />
        </Limit>
        <Limit
          label="Pay only a part with points"
          on={form.hasMost}
          disabled={off}
          onChange={(hasMost) => set({ hasMost })}
        >
          <Field
            label="Most of a bill, in percent"
            inputMode="numeric"
            autoComplete="off"
            maxLength={3}
            value={form.most}
            disabled={off}
            error={most === undefined ? 'Type a number from 1 to 100.' : undefined}
            onChange={(e) => set({ most: e.target.value })}
          />
        </Limit>
        <Limit
          label="Levels for regular guests"
          hint="By the points of their bills in the last year."
          on={form.levels.length > 0}
          disabled={off}
          onChange={(on) =>
            set({ levels: on ? [{ name: 'Gold', from: '1000', times: '1.5' }] : [] })
          }
        >
          {form.levels.map((level, i) => (
            <fieldset key={i} className="flex flex-col gap-2">
              <legend className="sr-only">Level {i + 1}</legend>
              <div className="grid grid-cols-3 items-start gap-2">
                <Field
                  label="Name"
                  autoComplete="off"
                  maxLength={30}
                  value={level.name}
                  disabled={off}
                  onChange={(e) => setLevel(i, { name: e.target.value })}
                />
                <Field
                  label="From points"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={8}
                  value={level.from}
                  disabled={off}
                  onChange={(e) => setLevel(i, { from: e.target.value })}
                />
                <Field
                  label="Times points"
                  inputMode="decimal"
                  autoComplete="off"
                  maxLength={5}
                  value={level.times}
                  disabled={off}
                  onChange={(e) => setLevel(i, { times: e.target.value })}
                />
              </div>
            </fieldset>
          ))}
          {!levelsOk && (
            <Problem text="Each level needs a name, more points than the one before, and 1 to 10 times the points." />
          )}
          <div className="flex gap-2">
            {form.levels.length < 3 && (
              <Button
                look="secondary"
                disabled={off}
                onClick={() =>
                  set({ levels: [...form.levels, { name: '', from: '', times: '2' }] })
                }
              >
                Add a level
              </Button>
            )}
            {form.levels.length > 1 && (
              <Button
                look="quiet"
                disabled={off}
                onClick={() => set({ levels: form.levels.slice(0, -1) })}
              >
                Remove the last
              </Button>
            )}
          </div>
        </Limit>
      </div>
      <Problem text={problem} />
      {canChange && (
        <Button busy={busy} disabled={off || !ok} onClick={save}>
          Save rules
        </Button>
      )}
    </>
  );
}
