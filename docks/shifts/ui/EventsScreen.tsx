import { replacePage, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, Field, PageHeader, useToast } from '@flicker/ui';
import { useRef, useState, type ReactNode } from 'react';
import {
  CARD,
  Hint,
  PAGE,
  Pair,
  post,
  Problem,
  problemText,
  ROW,
  useWork,
  Waiting,
} from './common';
import { EVENTS_HREF, SHIFTS_PATH, today, whenText } from './model';

interface Event {
  readonly id: string;
  readonly name: string;
  readonly from: string;
  readonly to: string;
}
interface Totals extends Event {
  readonly isRemoved: boolean;
  readonly totals: readonly { method: string; paise: number; count: number }[] | null;
}
const METHODS = [
  ['cash', 'Cash'],
  ['upi', 'UPI'],
  ['card', 'Card'],
] as const;

/** What a dinner or a party brought in: a span of time with a name. */
export default function EventsScreen({ canChange, rest }: ScreenProps) {
  const [page = ''] = rest.split('/');
  return (
    <div className={PAGE}>
      {page === '' ? (
        <List canChange={canChange} />
      ) : page === 'new' && canChange ? (
        <NewEvent />
      ) : (
        <EventPage key={page} id={page} canChange={canChange} />
      )}
    </div>
  );
}

const spanText = ({ from, to }: Event) => `${whenText(from)} to ${whenText(to)}`;

function List({ canChange }: { canChange: boolean }) {
  const { data, error, reload } = useServer<{ events: Event[] }>(
    `${SHIFTS_PATH}/events?limit=100`,
    { live: true },
  );
  const add = canChange && (
    <Button onClick={() => (window.location.hash = `${EVENTS_HREF}/new`)}>Add an event</Button>
  );
  return (
    <>
      <PageHeader title="Event totals" />
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : data.events.length === 0 ? (
        <Empty title="No events yet" action={add}>
          Give a dinner or a party a name and its hours, and see what guests paid in that time.
        </Empty>
      ) : (
        <>
          <ul className={CARD}>
            {data.events.map((event) => (
              <li key={event.id}>
                <a
                  href={`${EVENTS_HREF}/${event.id}`}
                  className={`${ROW} flex-col items-start justify-center gap-0`}
                >
                  <span className="max-w-full truncate text-label-lg">{event.name}</span>
                  <span className="text-caption text-on-surface-variant">{spanText(event)}</span>
                </a>
              </li>
            ))}
          </ul>
          {add}
        </>
      )}
    </>
  );
}

/** What somebody picks is Indian time, wherever this browser is. */
const inIndia = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);

function NewEvent() {
  const toast = useToast();
  const { run, busy } = useWork();
  const [name, setName] = useState('');
  const [day, setDay] = useState(today);
  const [from, setFrom] = useState('18:00');
  const [to, setTo] = useState('23:00');
  const [problem, setProblem] = useState<string>();
  const id = useRef(crypto.randomUUID());
  const isFilled = name.trim() !== '' && day !== '' && from !== '' && to !== '' && from !== to;
  const isNextDay = to < from;
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const start = inIndia(day, from);
        const end = inIndia(day, to);
        if (isNextDay) end.setTime(end.getTime() + 86_400_000);
        await post('/events', id.current, {
          ...{ name: name.trim(), from: start.toISOString(), to: end.toISOString() },
        });
        toast('Event added');
        replacePage(`${EVENTS_HREF}/${id.current}`);
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <>
      <PageHeader title="Add an event" back={EVENTS_HREF} />
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (isFilled) void save();
        }}
      >
        <Field
          label="Name"
          autoComplete="off"
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field label="Day" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="From" type="time" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Field
            label={isNextDay ? 'Until, next day' : 'Until'}
            type="time"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        <Problem text={problem} />
        <Button type="submit" block busy={busy} disabled={!isFilled}>
          Add event
        </Button>
      </form>
    </>
  );
}

function EventPage({ id, canChange }: { id: string; canChange: boolean }) {
  const toast = useToast();
  const { run, busy } = useWork();
  const { data, error, reload } = useServer<{ event: Totals }>(`${SHIFTS_PATH}/events/${id}`, {
    live: { recordIds: [id] },
  });
  const header = (title: string, children?: ReactNode) => (
    <PageHeader title={title} back={EVENTS_HREF}>
      {children}
    </PageHeader>
  );
  if (!data) {
    return (
      <>
        {header('Event')}
        <Waiting error={error} reload={() => reload()} />
      </>
    );
  }
  const { event } = data;
  const { totals } = event;
  const sum = (totals ?? []).reduce((all, t) => all + t.paise, 0);
  const count = (totals ?? []).reduce((all, t) => all + t.count, 0);
  const remove = () =>
    run(async () => {
      await post(`/events/${id}/remove`, crypto.randomUUID(), {});
      toast('Removed. The payments stay as they are.');
      replacePage(EVENTS_HREF);
    });
  return (
    <>
      {header(event.name)}
      <Hint>{spanText(event)}</Hint>
      {totals === null ? (
        <Hint>Payments is switched off, so there is nothing to add up.</Hint>
      ) : (
        <section aria-label="Paid in this time" className={`${CARD} *:px-4 *:py-3`}>
          <Pair strong name={`From ${count} ${count === 1 ? 'payment' : 'payments'}`} paise={sum} />
          {METHODS.map(([method, name]) => (
            <Pair
              key={method}
              name={name}
              paise={totals.find((t) => t.method === method)?.paise ?? 0}
            />
          ))}
        </section>
      )}
      <div className="flex gap-2 print:hidden">
        <Button look="secondary" onClick={() => window.print()}>
          Print
        </Button>
        {canChange && !event.isRemoved && (
          <Button look="quiet" busy={busy} onClick={() => void remove()}>
            Remove event
          </Button>
        )}
      </div>
    </>
  );
}
