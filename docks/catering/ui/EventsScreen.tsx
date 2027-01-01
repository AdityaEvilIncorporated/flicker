import { replacePage, useServer, useSignedIn, type ScreenProps } from '@flicker/dock-sdk/ui';
import { rupees } from '@flicker/dock-sdk/counter';
import { businessDate } from '@flicker/money';
import { Button, Empty, PageHeader } from '@flicker/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { LIST, Line, NeedsInternet, NOTE, PAGE, Waiting } from './common';
import { Editor } from './Editor';
import { EventPage } from './EventPage';
import {
  eventHref,
  EVENTS,
  monthHref,
  monthPath,
  stateText,
  titleOf,
  type ListedEvent,
  type Month,
} from './model';
import { dayText, guestsText, minuteText, monthText, otherMonth, shortDay, weeksOf } from './words';

/** The calendar, a new quote, or one event: what follows `events/` says which. */
export default function EventsScreen({ rest, canChange, canFinish }: ScreenProps) {
  const { can } = useSignedIn();
  const [first = '', second = ''] = rest.split('/');
  const mayQuote = can('outlets.prices');
  if (first === '' || first === 'month') {
    const month = /^20\d\d-(0[1-9]|1[0-2])$/.test(second)
      ? second
      : businessDate(new Date()).slice(0, 7);
    return <Calendar key={month} month={month} mayAdd={canChange && mayQuote} />;
  }
  if (first === 'new' || second === 'edit') {
    return canChange && mayQuote ? (
      <Editor
        key={rest}
        eventId={first === 'new' ? undefined : first}
        firstDay={first === 'new' && /^20\d\d-\d\d-\d\d$/.test(second) ? second : ''}
      />
    ) : (
      <div className={PAGE}>
        <PageHeader title="Quote" back={EVENTS} />
        <Empty title="Quotes cannot be changed now">You can still look at them.</Empty>
      </div>
    );
  }
  return (
    <EventPage
      key={first}
      id={first}
      canChange={canChange && mayQuote}
      canFinish={canFinish}
      mayQuote={mayQuote}
    />
  );
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ROUND = 'grid size-touch shrink-0 place-items-center rounded';

function Calendar({ month, mayAdd }: { month: string; mayAdd: boolean }) {
  const { data, error, reload } = useServer<Month>(monthPath(month), { live: true });
  const [chosen, setChosen] = useState<string>();
  const go = (by: 1 | -1) => replacePage(monthHref(otherMonth(month, by)));
  const events = data?.events ?? [];
  const on = (day: string) => events.filter((one) => one.day === day);
  const shown = chosen === undefined ? events : on(chosen);
  const days = [...new Set(shown.map((one) => one.day))];
  const isNew = `${EVENTS}/new${chosen === undefined ? '' : `/${chosen}`}`;
  return (
    <div className="flex w-full flex-col gap-5">
      <NeedsInternet />
      {data !== undefined && data.asked.length > 0 && (
        <section aria-labelledby="asked" className="column flex flex-col gap-2">
          <h2 id="asked" className="text-title">
            Customers want a change
          </h2>
          <ul className={LIST}>
            {data.asked.map((one) => (
              <Line
                key={one.id}
                href={eventHref(one.id)}
                name={titleOf(one)}
                under={`${dayText(one.day)}, ${guestsText(one.guests)}`}
              />
            ))}
          </ul>
        </section>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <section aria-label="Calendar" className="panel p-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Month before"
              className={ROUND}
              onClick={() => go(-1)}
            >
              <ChevronLeft aria-hidden className="size-5" />
            </button>
            <h2 aria-live="polite" className="grow text-center text-title">
              {monthText(month)}
            </h2>
            <button type="button" aria-label="Month after" className={ROUND} onClick={() => go(1)}>
              <ChevronRight aria-hidden className="size-5" />
            </button>
          </div>
          <table className="w-full table-fixed border-separate border-spacing-0.5">
            <thead>
              <tr>
                {WEEKDAYS.map((name) => (
                  <th key={name} scope="col" className="py-1 text-caption">
                    <abbr title={name} className="no-underline">
                      {name.slice(0, 2)}
                    </abbr>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeksOf(month).map((week, i) => (
                <tr key={i}>
                  {week.map((day, j) => (
                    <td key={j} className="p-0 align-top">
                      {day !== null && (
                        <DayCell
                          day={day}
                          events={on(day)}
                          isToday={day === data?.today}
                          isChosen={day === chosen}
                          onPick={() => setChosen(day === chosen ? undefined : day)}
                        />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <div className="flex flex-col gap-4">
          {mayAdd && (
            <Button block onClick={() => (window.location.hash = isNew)}>
              {chosen === undefined ? 'New quote' : `New quote for ${shortDay(chosen)}`}
            </Button>
          )}
          {data === undefined ? (
            <Waiting error={error} reload={reload} />
          ) : days.length === 0 ? (
            <Empty title={chosen === undefined ? 'Nothing this month' : 'Nothing on this day'}>
              {mayAdd
                ? 'Write a quote, send the link, and it is here once it is saved.'
                : 'A manager writes the quotes.'}
            </Empty>
          ) : (
            days.map((day) => <DayList key={day} day={day} events={on(day)} />)
          )}
        </div>
      </div>
    </div>
  );
}

const isOn = (one: ListedEvent) => one.state !== 'cancelled';

function DayCell({
  day,
  events,
  isToday,
  isChosen,
  onPick,
}: {
  day: string;
  events: readonly ListedEvent[];
  isToday: boolean;
  isChosen: boolean;
  onPick: () => void;
}) {
  const open = events.filter(isOn);
  const count =
    open.length === 0 ? '' : `, ${open.length === 1 ? '1 event' : `${open.length} events`}`;
  const look = isChosen
    ? 'bg-on-surface text-surface-bright'
    : open.length > 1
      ? 'bg-secondary-container text-on-secondary-container'
      : open.length === 1
        ? 'bg-surface-high'
        : '';
  return (
    <button
      type="button"
      aria-pressed={isChosen}
      onClick={onPick}
      className={`flex min-h-touch w-full flex-col items-stretch rounded px-1 py-1 text-left lg:min-h-20 lg:px-2 ${look}`}
    >
      <span className="sr-only">
        {dayText(day)}
        {isToday ? ', today' : ''}
        {count}
      </span>
      <span aria-hidden className="flex flex-col">
        <span
          className={`text-center lg:text-left ${isToday ? 'text-label-lg underline underline-offset-4' : ''}`}
        >
          {Number(day.slice(8))}
        </span>
        {open.length > 0 && (
          <span className="figure text-center text-caption lg:hidden">{open.length}</span>
        )}
        {open.slice(0, 2).map((one) => (
          <span key={one.id} className="hidden truncate text-caption lg:block">
            {titleOf(one)}
          </span>
        ))}
        {open.length > 2 && (
          <span className="hidden text-caption lg:block">and {open.length - 2} more</span>
        )}
      </span>
    </button>
  );
}

function DayList({ day, events }: { day: string; events: readonly ListedEvent[] }) {
  const open = events.filter(isOn).length;
  return (
    <section aria-label={dayText(day)} className="flex flex-col gap-2">
      <h3 className="text-title">{dayText(day)}</h3>
      {open > 1 && <p className={NOTE}>{open} events on this day.</p>}
      <ul className={LIST}>
        {events.map((one) => (
          <Line
            key={one.id}
            href={eventHref(one.id)}
            name={titleOf(one)}
            under={`${minuteText(one.minute)}, ${guestsText(one.guests)}${one.customer === null ? '' : `, ${one.customer}`}`}
            end={
              <>
                <span className="block">{stateText(one)}</span>
                {one.leftPaise > 0 && (
                  <span className="block text-caption text-on-surface-variant">
                    {rupees(one.leftPaise)} to pay
                  </span>
                )}
              </>
            }
          />
        ))}
      </ul>
    </section>
  );
}
