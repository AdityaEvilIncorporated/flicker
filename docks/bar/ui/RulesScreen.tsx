import { leaveTo, useOnline, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Field, PageHeader, Select, Toggle, useToast } from '@flicker/ui';
import { X } from 'lucide-react';
import { useState } from 'react';
import type { Span } from '../rules';
import {
  Foot,
  Hint,
  Line,
  LIST,
  NeedsInternet,
  PAGE,
  post,
  Problem,
  problemText,
  useRecordId,
  useWork,
  Waiting,
} from './common';
import { dateText, DRINKS_HREF, readWhole, today, type DryDay, type Rules } from './model';
import { useBar } from './now';

/** The owner types what their licence and their state say. Nothing here knows the law. */
export default function RulesScreen({ canChange }: ScreenProps) {
  const { data, error, reload } = useBar();
  return (
    <div className={PAGE}>
      <PageHeader title="Bar rules" />
      {!data ? (
        <Waiting error={error} reload={reload} />
      ) : (
        <>
          <EditRules
            rules={data.rules}
            hasDrinks={data.drinks.length > 0}
            canChange={canChange}
            reload={reload}
          />
          <DryDays days={data.dryDays} canChange={canChange} reload={reload} />
        </>
      )}
    </div>
  );
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** From Monday, as a week is read. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
/**
 * What is said to hold in a few states, as a hint only. Checked in January 2027 against a list from
 * November 2026. The rules change, and sources differ for other states.
 */
const AGE_HINTS: Readonly<Record<string, string>> = {
  'Andhra Pradesh': '21',
  Chandigarh: '25',
  Delhi: '25',
  Haryana: '21',
  'Himachal Pradesh': '18',
  Kerala: '23',
  Maharashtra: '25, and 21 for beer',
  Punjab: '25',
  Rajasthan: '18',
  'Tamil Nadu': '21',
  Telangana: '21',
  'Uttar Pradesh': '21',
  'West Bengal': '21',
};
const OTHER = 'Another state';

const timeOf = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const minuteOf = (time: string) => {
  const [hour = Number.NaN, minute = Number.NaN] = time.split(':').map(Number);
  return hour * 60 + minute;
};
type Typed = { readonly from: string; readonly to: string } | null;
const toTyped = (span: Span | null): Typed =>
  span && { from: timeOf(span.from), to: timeOf(span.to) };
const readSpan = (typed: Typed): Span | null | undefined => {
  if (typed === null) return null;
  const span = { from: minuteOf(typed.from), to: minuteOf(typed.to) };
  return Number.isNaN(span.from) || Number.isNaN(span.to) || span.from === span.to
    ? undefined
    : span;
};

function EditRules({
  rules,
  hasDrinks,
  canChange,
  reload,
}: {
  rules: Rules | null;
  hasDrinks: boolean;
  canChange: boolean;
  reload: () => void;
}) {
  const [age, setAge] = useState(rules ? String(rules.legalAge) : '');
  const [state, setState] = useState(OTHER);
  // Nothing is filled in before the owner typed it: a guess could be taken for the law.
  const [hours, setHours] = useState<readonly Typed[]>(
    () => rules?.hours.map(toTyped) ?? Array<Typed>(7).fill({ from: '', to: '' }),
  );
  const [isInside, setInside] = useState(rules?.taxInside ?? false);
  const [licence, setLicence] = useState(rules?.licence ?? '');
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const legalAge = readWhole(age, 40);
  const isAge = legalAge !== undefined && legalAge >= 18;
  const spans = hours.map(readSpan);
  const isGood = isAge && spans.every((one) => one !== undefined);
  const set = (day: number, next: Typed) =>
    setHours(hours.map((one, n) => (n === day ? next : one)));
  const monday = hours[1] ?? null;

  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = {
          ...{ legalAge, hours: spans, taxInside: isInside, licence: licence.trim() || null },
        };
        await post('/rules', recordId(body), body);
        reload();
        toast('Bar rules saved');
        if (!hasDrinks) leaveTo(DRINKS_HREF);
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <>
      <Hint>
        Your licence and your state decide these. Ask your excise office if you are not sure.
      </Hint>
      <section aria-label="Legal age" className="flex flex-col gap-3">
        <h2 className="text-title">Legal age</h2>
        <Select
          label="State"
          value={state}
          options={[OTHER, ...Object.keys(AGE_HINTS)].map((value) => ({ value, label: value }))}
          onChange={setState}
        />
        <Field
          label="Guests must be at least"
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          disabled={!canChange}
          value={age}
          onChange={(e) => setAge(e.target.value)}
          hint={
            AGE_HINTS[state] === undefined
              ? 'It is between 18 and 25, and each state has its own.'
              : `${state}: ${AGE_HINTS[state]}, as far as we know. Check it.`
          }
          {...(age.trim() !== '' && !isAge ? { error: 'Type an age from 18' } : {})}
        />
      </section>
      <section aria-label="Selling hours" className="flex flex-col gap-2">
        <h2 className="text-title">Selling hours</h2>
        <Hint>Outside them nobody can add alcohol, and no manager can allow it.</Hint>
        <ul className={LIST}>
          {WEEK.map((day) => {
            const typed = hours[day] ?? null;
            const span = spans[day];
            return (
              <li key={day} className="flex flex-col gap-2 px-4 py-2">
                <Toggle
                  label={DAYS[day]}
                  {...(span && span.to < span.from ? { hint: 'Ends after midnight' } : {})}
                  checked={typed !== null}
                  disabled={!canChange}
                  onChange={(isOn) => set(day, isOn ? (monday ?? { from: '', to: '' }) : null)}
                />
                {typed && (
                  <div className="grid grid-cols-2 gap-2 pb-1">
                    {(['from', 'to'] as const).map((end) => (
                      <input
                        key={end}
                        type="time"
                        aria-label={`${DAYS[day]} ${end}`}
                        disabled={!canChange}
                        value={typed[end]}
                        onChange={(e) => set(day, { ...typed, [end]: e.target.value })}
                        className="h-touch w-full rounded border border-outline bg-surface-bright px-3 text-body-lg"
                      />
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {canChange && readSpan(monday) !== undefined && (
          <Button look="quiet" onClick={() => setHours(Array<Typed>(7).fill(monday))}>
            Same as Monday every day
          </Button>
        )}
      </section>
      <section aria-label="On the bill" className="flex flex-col gap-3">
        <h2 className="text-title">On the bill</h2>
        <div className="panel px-4 py-2">
          <Toggle
            label="Prices include the state tax"
            hint="Otherwise it is added on the bill. It counts for what is poured from now on."
            checked={isInside}
            disabled={!canChange}
            onChange={setInside}
          />
        </div>
        <Field
          label="Liquor licence number"
          hint="Printed on each bar bill. It can stay empty."
          maxLength={60}
          autoComplete="off"
          disabled={!canChange}
          value={licence}
          onChange={(e) => setLicence(e.target.value)}
        />
      </section>
      <Problem text={problem} />
      <NeedsInternet />
      {canChange && (
        <Button busy={busy} disabled={!isGood || !online} onClick={() => void save()}>
          Save bar rules
        </Button>
      )}
    </>
  );
}

function DryDays({
  days,
  canChange,
  reload,
}: {
  days: readonly DryDay[];
  canChange: boolean;
  reload: () => void;
}) {
  const [day, setDay] = useState('');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const { run, busy } = useWork();
  const send = (path: string, body: object, then?: () => void) =>
    run(
      async () => {
        setProblem(undefined);
        await post(path, recordId({ path, body }), body);
        then?.();
        reload();
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <section aria-label="Dry days" className="flex flex-col gap-3">
      <div>
        <h2 className="text-title">Dry days</h2>
        <Hint>The whole day, from midnight to midnight.</Hint>
      </div>
      {days.length > 0 && (
        <ul aria-label="Dry days to come" className={LIST}>
          {days.map((one) => (
            <Line
              key={one.id}
              name={one.name}
              under={dateText(one.day)}
              {...(canChange
                ? {
                    end: (
                      <button
                        type="button"
                        aria-label={`Remove ${one.name}`}
                        disabled={!online}
                        onClick={() => void send(`/dry-days/${one.id}/remove`, {})}
                        className="grid size-touch place-items-center rounded disabled:opacity-40"
                      >
                        <X aria-hidden className="size-5" />
                      </button>
                    ),
                  }
                : {})}
            />
          ))}
        </ul>
      )}
      <Problem text={problem} />
      {canChange && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field
              label="Day"
              type="date"
              min={today()}
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
            <Field
              label="Why"
              placeholder="Republic Day"
              maxLength={60}
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <Button
            look="secondary"
            busy={busy}
            disabled={day === '' || name.trim() === '' || !online}
            onClick={() =>
              void send('/dry-days', { day, name: name.trim() }, () => {
                setDay('');
                setName('');
              })
            }
          >
            Add dry day
          </Button>
        </>
      )}
    </section>
  );
}
