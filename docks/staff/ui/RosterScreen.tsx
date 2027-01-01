import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, Field, PageHeader, Sheet, useToast } from '@flicker/ui';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { addDays, mondayOf } from '../rules';
import {
  Hint,
  LIST,
  OfflineNote,
  Pick,
  post,
  Problem,
  problemText,
  useRecordId,
  useWork,
  Waiting,
} from './common';
import {
  dateText,
  endAfter,
  fieldTime,
  lengthText,
  readTime,
  spanText,
  STAFF_PATH,
  today,
  type Person,
  type Span,
} from './model';

interface Shift {
  readonly id: string;
  readonly staffId: string;
  readonly day: string;
  /** As planned now. Null once taken off. */
  readonly hours: Span | null;
  /** As staff see it. */
  readonly published: Span | null;
}
interface Roster {
  readonly today: string;
  readonly people: readonly Person[];
  readonly shifts: readonly Shift[];
}
interface Cell {
  readonly person: Person;
  readonly day: string;
  readonly shift?: Shift;
}

const isSame = (a: Span | null, b: Span | null) => a?.from === b?.from && a?.to === b?.to;
const isDraft = (one: Shift) => !isSame(one.hours, one.published);
const weekText = (week: string) => `${dateText(week)} to ${dateText(addDays(week, 6))}`;
const dayOnly = (day: string) => {
  const [weekday = '', rest = ''] = dateText(day).split(/,? (.*)/s);
  return { weekday, date: rest.split(' ')[0] ?? '' };
};

/** Who works when, a week at a time. Staff see it once it is published. */
export default function RosterScreen({ canChange }: ScreenProps) {
  const [week, setWeek] = useState(() => mondayOf(today()));
  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <PageHeader title="Roster" />
      <div className="flex items-center justify-between gap-2 lg:justify-start">
        <Step label="Week before" onClick={() => setWeek(addDays(week, -7))}>
          <ChevronLeft aria-hidden className="size-5" />
        </Step>
        <h2 className="text-title" aria-live="polite">
          {weekText(week)}
        </h2>
        <Step label="Week after" onClick={() => setWeek(addDays(week, 7))}>
          <ChevronRight aria-hidden className="size-5" />
        </Step>
      </div>
      <Week key={week} week={week} canChange={canChange} />
    </div>
  );
}

const Step = ({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <button
    type="button"
    aria-label={label}
    onClick={onClick}
    className="grid size-touch shrink-0 place-items-center rounded bg-surface-high"
  >
    {children}
  </button>
);

function Week({ week, canChange }: { week: string; canChange: boolean }) {
  const { data, error, loadedAt, reload } = useServer<Roster>(`${STAFF_PATH}/roster?week=${week}`, {
    live: true,
    liveEveryMs: 3_000,
  });
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const [day, setDay] = useState(() => (days.includes(today()) ? today() : week));
  const [open, setOpen] = useState<Cell>();
  const toast = useToast();
  const { run, busy } = useWork();
  const recordId = useRecordId();
  if (!data) return <Waiting error={error} reload={() => reload()} />;
  const { people, shifts } = data;
  if (people.length === 0) {
    return <Empty title="No staff yet">Add people to the staff list first.</Empty>;
  }

  const drafts = shifts.filter(isDraft).length;
  const isPast = addDays(week, 6) < data.today;
  const mayEdit = (one: string) => canChange && one >= data.today;
  const of = (person: Person, one: string) =>
    shifts.filter((s) => s.staffId === person.id && s.day === one && (s.hours || s.published));
  const hoursOf = (person: Person) =>
    shifts
      .filter((s) => s.staffId === person.id)
      .reduce((sum, { hours }) => sum + (hours ? hours.to - hours.from : 0), 0);

  const copy = () =>
    run(async () => {
      const { copied } = await post<{ copied: number }>(
        ...(['/roster/copy', crypto.randomUUID(), { week }] as const),
      );
      toast(
        copied === 0
          ? 'Nothing to copy from last week'
          : `${copied} ${copied === 1 ? 'shift' : 'shifts'} copied`,
      );
      reload();
    });
  const publish = () =>
    run(async () => {
      await post('/roster/publish', recordId({ week, shifts }), { week });
      toast('Published. Staff see it now');
      reload();
    });
  const cells = (person: Person, one: string) => (
    <Cells
      name={person.name}
      day={one}
      shifts={of(person, one)}
      mayEdit={mayEdit(one) && person.active !== false}
      onOpen={(shift) => setOpen({ person, day: one, ...(shift && { shift }) })}
    />
  );

  return (
    <>
      <OfflineNote since={loadedAt}>The roster cannot be changed without internet.</OfflineNote>
      <div className="flex flex-col gap-3 lg:hidden">
        <div role="group" aria-label="Day" className="grid grid-cols-7 gap-1">
          {days.map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={one === day}
              aria-label={dateText(one)}
              onClick={() => setDay(one)}
              className="pick h-14 flex-col gap-0 px-0 leading-tight"
            >
              <span className="text-caption">{dayOnly(one).weekday}</span>
              <span className="text-title">{dayOnly(one).date}</span>
            </button>
          ))}
        </div>
        <ul className={LIST}>
          {people.map((person) => (
            <li key={person.id} className="flex items-center gap-3 px-4 py-2">
              <span className="min-w-0 grow text-label-lg break-words">{person.name}</span>
              <div className="w-36 shrink-0">{cells(person, day)}</div>
            </li>
          ))}
        </ul>
      </div>
      <div className="hidden panel overflow-x-auto lg:block">
        <table className="w-full table-fixed border-collapse text-left">
          <caption className="sr-only">Roster, {weekText(week)}</caption>
          <thead>
            <tr>
              <th scope="col" className="w-40 px-4 py-3 text-label text-on-surface-variant">
                Name
              </th>
              {days.map((one) => (
                <th
                  key={one}
                  scope="col"
                  className={`px-1 py-3 text-label ${one === data.today ? '' : 'text-on-surface-variant'}`}
                >
                  {dayOnly(one).weekday} {dayOnly(one).date}
                  {one === data.today && <span className="sr-only"> (today)</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-variant border-t border-outline-variant">
            {people.map((person) => (
              <tr key={person.id}>
                <th scope="row" className="px-4 py-2 font-normal">
                  <span className="block text-label-lg break-words">{person.name}</span>
                  <span className="block text-caption text-on-surface-variant">
                    {lengthText(hoursOf(person))}
                  </span>
                </th>
                {days.map((one) => (
                  <td key={one} className="px-1 py-2 align-middle">
                    {cells(person, one)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canChange && !isPast && (
        <div className="flex flex-col gap-2">
          {drafts > 0 && (
            <Hint>
              {drafts === 1 ? 'One change is' : `${drafts} changes are`} not published. Staff do not
              see {drafts === 1 ? 'it' : 'them'} yet.
            </Hint>
          )}
          <div className="flex flex-wrap gap-2">
            <Button disabled={drafts === 0} busy={busy} onClick={() => void publish()}>
              Publish roster
            </Button>
            <Button look="secondary" busy={busy} onClick={() => void copy()}>
              Copy last week
            </Button>
          </div>
        </div>
      )}
      <Sheet
        open={open !== undefined}
        onClose={() => setOpen(undefined)}
        title={open ? `${open.person.name}, ${dateText(open.day)}` : ''}
      >
        {open && (
          <Edit
            key={`${open.person.id} ${open.day} ${open.shift?.id}`}
            {...open}
            usual={usualSpans(shifts)}
            onAnother={() => setOpen({ person: open.person, day: open.day })}
            onSaved={() => {
              setOpen(undefined);
              reload();
            }}
          />
        )}
      </Sheet>
    </>
  );
}

/** The hours used most in this week, to pick instead of typing. */
function usualSpans(shifts: readonly Shift[]): Span[] {
  const counts = new Map<string, { span: Span; count: number }>();
  for (const { hours } of shifts) {
    if (!hours) continue;
    const key = `${hours.from} ${hours.to}`;
    const so = counts.get(key);
    counts.set(key, { span: hours, count: (so?.count ?? 0) + 1 });
  }
  return [...counts.values()]
    .toSorted((a, b) => b.count - a.count || a.span.from - b.span.from)
    .slice(0, 4)
    .map((one) => one.span);
}

function Cells({
  name,
  day,
  shifts,
  mayEdit,
  onOpen,
}: {
  name: string;
  day: string;
  shifts: readonly Shift[];
  mayEdit: boolean;
  onOpen: (shift?: Shift) => void;
}) {
  const planned = shifts.filter((one) => one.hours);
  const gone = shifts.filter((one) => !one.hours);
  return (
    <div className="flex flex-col gap-1">
      {planned.map((one) => {
        const text = one.hours ? spanText(one.hours) : '';
        const look = `flex min-h-touch w-full items-center justify-center rounded px-1 text-center text-label ${
          isDraft(one) ? 'border-2 border-dashed border-outline' : 'bg-surface-mid'
        }`;
        return mayEdit ? (
          <button
            key={one.id}
            type="button"
            onClick={() => onOpen(one)}
            aria-label={`${name}, ${dateText(day)}, ${text}${isDraft(one) ? ', not published' : ''}`}
            className={look}
          >
            {text}
          </button>
        ) : (
          <span key={one.id} className={look}>
            {text}
          </span>
        );
      })}
      {gone.map((one) => (
        <span key={one.id} className="text-center text-caption text-on-surface-variant">
          <s>{one.published && spanText(one.published)}</s>
          <span className="sr-only"> taken off, not published</span>
        </span>
      ))}
      {planned.length === 0 &&
        (mayEdit ? (
          <button
            type="button"
            onClick={() => onOpen()}
            aria-label={`Add a shift for ${name}, ${dateText(day)}`}
            className="grid min-h-touch w-full place-items-center rounded text-on-surface-variant hover:bg-surface-low"
          >
            <Plus aria-hidden className="size-5" />
          </button>
        ) : (
          gone.length === 0 && (
            <span className="grid min-h-touch place-items-center text-label text-on-surface-variant">
              Off
            </span>
          )
        ))}
    </div>
  );
}

function Edit({
  person,
  day,
  shift,
  usual,
  onSaved,
  onAnother,
}: Cell & { usual: readonly Span[]; onSaved: () => void; onAnother: () => void }) {
  const now = shift?.hours;
  const [from, setFrom] = useState(now ? fieldTime(now.from) : '');
  const [to, setTo] = useState(now ? fieldTime(now.to) : '');
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork();
  const recordId = useRecordId();
  const [start, end] = [readTime(from), readTime(to)];
  const hours =
    start === undefined || end === undefined
      ? undefined
      : { from: start, to: endAfter(start, end) };
  const tooLong = hours !== undefined && hours.to - hours.from > 16 * 60;
  const key = hours && spanText(hours);

  const save = (next: Span | null) =>
    run(
      async () => {
        setProblem(undefined);
        const body = shift ? { hours: next } : { staffId: person.id, day, ...next };
        await post(
          shift ? `/roster/shifts/${shift.id}` : '/roster/shifts',
          recordId({ shift: shift?.id, body }),
          body,
        );
        onSaved();
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <div className="flex flex-col gap-4">
      {usual.length > 0 && (
        <Pick
          label="Usual hours"
          value={key}
          options={usual.map((one) => ({ value: spanText(one), label: spanText(one) }))}
          onChange={(text) => {
            const found = usual.find((one) => spanText(one) === text);
            if (!found) return;
            setFrom(fieldTime(found.from));
            setTo(fieldTime(found.to));
          }}
        />
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="From" type="time" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Field
          label="To"
          type="time"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          error={tooLong ? 'Longer than 16 hours' : undefined}
          {...(hours && hours.to > 1_440 ? { hint: 'On the next morning' } : {})}
        />
      </div>
      <Problem text={problem} />
      <Button
        block
        disabled={!hours || tooLong || (now !== undefined && isSame(hours, now))}
        busy={busy}
        onClick={() => hours && void save(hours)}
      >
        Save shift
      </Button>
      {shift && (
        <div className="flex flex-wrap gap-2">
          <Button look="secondary" disabled={busy} onClick={() => void save(null)}>
            Take off
          </Button>
          <Button look="secondary" disabled={busy} onClick={onAnother}>
            Add a second shift
          </Button>
        </div>
      )}
    </div>
  );
}
