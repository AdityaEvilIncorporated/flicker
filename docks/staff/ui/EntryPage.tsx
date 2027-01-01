import { leaveTo, useServer } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Field, PageHeader, Select, useToast } from '@flicker/ui';
import { useState } from 'react';
import { addDays, minutesOf, momentOf } from '../rules';
import {
  Group,
  Hint,
  Line,
  PAGE,
  post,
  Problem,
  problemText,
  useRecordId,
  useWork,
  Waiting,
  Why,
} from './common';
import {
  clockText,
  dateText,
  dayAndMinute,
  dayHref,
  endAfter,
  fieldTime,
  lengthText,
  readTime,
  STAFF_PATH,
  today,
  whenText,
  type Entry,
  type Person,
} from './model';

const WHY = ['Forgot', 'Phone problem'] as const;

interface Times {
  readonly inAt: string;
  readonly outAt: string | null;
}
interface Typed {
  readonly day: string;
  readonly from: string;
  readonly to: string;
}
const typedFrom = ({ inAt, outAt }: Times): Typed => {
  const { day, minute } = dayAndMinute(inAt);
  const to = outAt === null ? '' : fieldTime(dayAndMinute(outAt).minute);
  return { day, from: fieldTime(minute), to };
};

/** What the fields say. A time that was not touched keeps its seconds. */
function readTimes(typed: Typed, before?: Times): Times | undefined {
  const [from, to] = [readTime(typed.from), readTime(typed.to)];
  if (from === undefined || typed.day === '' || (typed.to !== '' && to === undefined)) return;
  const was = before && typedFrom(before);
  const sameIn = was?.day === typed.day && was.from === typed.from;
  const inAt = sameIn && before ? before.inAt : momentOf(typed.day, from).toISOString();
  if (to === undefined) return { inAt, outAt: null };
  const sameOut = sameIn && was.to === typed.to && before?.outAt;
  return {
    inAt,
    outAt: sameOut || momentOf(typed.day, endAfter(from, to)).toISOString(),
  };
}

function TimeFields({ typed, onChange }: { typed: Typed; onChange: (typed: Typed) => void }) {
  const [from, to] = [readTime(typed.from), readTime(typed.to)];
  const overnight = from !== undefined && to !== undefined && to <= from;
  return (
    <>
      <Field
        label="Day"
        type="date"
        max={today()}
        value={typed.day}
        onChange={(e) => onChange({ ...typed, day: e.target.value })}
      />
      <div className="grid grid-cols-2 gap-3">
        <Field
          label="Came"
          type="time"
          value={typed.from}
          onChange={(e) => onChange({ ...typed, from: e.target.value })}
        />
        <Field
          label="Left"
          type="time"
          value={typed.to}
          onChange={(e) => onChange({ ...typed, to: e.target.value })}
          {...(overnight && typed.day !== ''
            ? { hint: `On ${dateText(addDays(typed.day, 1))}` }
            : typed.to === ''
              ? { hint: 'Empty while they are here' }
              : {})}
        />
      </div>
    </>
  );
}

/** For somebody who came or left without checking in. */
export function AddEntry({ day, canChange }: { day: string; canChange: boolean }) {
  const { data, error, reload } = useServer<{ people: Person[] }>(`${STAFF_PATH}/people`);
  const [staffId, setStaffId] = useState('');
  const [typed, setTyped] = useState<Typed>({ day, from: '', to: '' });
  const [reason, setReason] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const toast = useToast();
  const { run, busy } = useWork();
  const times = readTimes(typed);
  const body = staffId !== '' && times && reason ? { staffId, ...times, reason } : undefined;
  const people = data?.people.filter((one) => one.active) ?? [];
  const save = () =>
    run(
      async () => {
        if (!body) return;
        setProblem(undefined);
        await post('/entries', recordId(body), body);
        toast('Entry added');
        leaveTo(dayHref(typed.day));
      },
      (failed) => setProblem(problemText(failed)),
    );
  return (
    <div className={PAGE}>
      <PageHeader title="Add entry" back={dayHref(day)} />
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        <>
          <Select
            label="Who"
            value={staffId}
            options={[
              { value: '', label: 'Choose a person' },
              ...people.map((one) => ({ value: one.id, label: one.name })),
            ]}
            onChange={setStaffId}
          />
          <TimeFields typed={typed} onChange={setTyped} />
          <Why usual={WHY} onChange={setReason} />
          <Problem text={problem} />
          <Button block disabled={!body || !canChange} busy={busy} onClick={() => void save()}>
            Add entry
          </Button>
        </>
      )}
    </div>
  );
}

interface Change extends Times {
  readonly id: string;
  readonly kind: 'in' | 'out' | 'added' | 'fixed' | 'removed' | 'file';
  readonly how: 'code' | 'printed' | 'counter' | null;
  readonly reason: string | null;
  readonly by: string | null;
  readonly madeOffline: boolean;
  readonly at: string;
}
interface Loaded {
  readonly entry: Entry;
  readonly changes: readonly Change[];
  readonly people: readonly Person[];
}

const HOW = {
  code: 'with the code on the counter',
  printed: 'with the printed code',
  counter: 'with a PIN at the counter',
} as const;

function changeText({ kind, how, inAt, outAt }: Change): string {
  const span = `${clockText(inAt)} to ${outAt === null ? 'now' : clockText(outAt)}`;
  switch (kind) {
    case 'in':
      return `Checked in ${how ? HOW[how] : ''}`;
    case 'out':
      return `Checked out ${how ? HOW[how] : ''}`;
    case 'added':
      return `Added, ${span}`;
    case 'fixed':
      return `Changed to ${span}`;
    case 'removed':
      return 'Removed';
    case 'file':
      return `From a file, ${span}`;
  }
}

/** One stay: when they came and left, and everything that was done to it. */
export function EntryPage({ id, canChange }: { id: string; canChange: boolean }) {
  const { data, error, reload } = useServer<Loaded>(`${STAFF_PATH}/entries/${id}`, { live: true });
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Entry" />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  const { entry, changes, people } = data;
  const nameOf = (staffId: string | null) =>
    staffId === null ? 'the owner' : (people.find((p) => p.id === staffId)?.name ?? 'somebody');
  const { inAt, outAt } = entry;
  return (
    <div className={PAGE}>
      <PageHeader title={nameOf(entry.staffId)} back={dayHref(entry.day)} />
      <div>
        <p className={`text-headline ${entry.isRemoved ? 'line-through' : ''}`}>
          {clockText(inAt)} to {outAt === null ? 'now' : clockText(outAt)}
        </p>
        <Hint>
          {dateText(entry.day)}
          {outAt !== null && `, ${lengthText(minutesOf(new Date(inAt), new Date(outAt)))}`}
          {entry.isRemoved && '. This was removed and does not count.'}
        </Hint>
      </div>
      {canChange && !entry.isRemoved && (
        // A change by somebody else begins the form again.
        <Fix key={`${inAt} ${outAt}`} entry={entry} onChanged={() => reload()} />
      )}
      <Group title="History">
        {changes.map((one) => (
          <Line
            key={one.id}
            name={changeText(one)}
            under={
              <>
                {whenText(one.at)}
                {one.kind !== 'in' && one.kind !== 'out' && `, by ${nameOf(one.by)}`}
                {one.reason !== null && `: ${one.reason}`}
                {one.madeOffline && ', without internet'}
              </>
            }
          />
        ))}
      </Group>
    </div>
  );
}

function Fix({ entry, onChanged }: { entry: Entry; onChanged: () => void }) {
  const [typed, setTyped] = useState(() => typedFrom(entry));
  const [reason, setReason] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const [whyRemove, setWhyRemove] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const toast = useToast();
  const { run, busy } = useWork();
  const seen = { inAt: entry.inAt, outAt: entry.outAt };
  const times = readTimes(typed, entry);
  const isNew = times && (times.inAt !== seen.inAt || times.outAt !== seen.outAt);

  const send = (what: 'fix' | 'remove', body: object, said: string) =>
    run(
      async () => {
        setProblem(undefined);
        await post(`/entries/${entry.id}/${what}`, recordId({ what, body }), body);
        toast(said);
        onChanged();
      },
      (failed) => {
        setRemoving(false);
        setProblem(problemText(failed));
      },
    );
  return (
    <>
      <section aria-label="Times" className="flex flex-col gap-4">
        <TimeFields typed={typed} onChange={setTyped} />
        {isNew && <Why usual={WHY} onChange={setReason} />}
        <Problem text={problem} />
        <div className="flex flex-wrap gap-2">
          {isNew && (
            <Button
              disabled={!reason}
              busy={busy}
              onClick={() => void send('fix', { ...times, seen, reason }, 'Entry changed')}
            >
              Save change
            </Button>
          )}
          <Button look="secondary" onClick={() => setRemoving(true)}>
            Remove entry
          </Button>
        </div>
      </section>
      <Dialog
        open={removing}
        onClose={() => setRemoving(false)}
        title="Remove this entry?"
        actions={
          <>
            <Button look="secondary" onClick={() => setRemoving(false)}>
              Keep it
            </Button>
            <Button
              look="danger"
              disabled={!whyRemove}
              busy={busy}
              onClick={() => void send('remove', { seen, reason: whyRemove }, 'Entry removed')}
            >
              Remove entry
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p>It stops counting. What was there stays in the history.</p>
          {removing && <Why usual={['Was not here', 'Twice']} onChange={setWhyRemove} />}
        </div>
      </Dialog>
    </>
  );
}
