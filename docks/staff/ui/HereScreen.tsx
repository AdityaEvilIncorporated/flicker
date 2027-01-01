import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Empty, PageHeader } from '@flicker/ui';
import { TriangleAlert } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { minutesOf } from '../rules';
import { DATE, Group, Line, LIST, PAGE, ROW, SECOND, Waiting } from './common';
import { AddEntry, EntryPage } from './EntryPage';
import { FilePage } from './FilePage';
import { HoursPage } from './HoursPage';
import {
  clockText,
  dateText,
  dayHref,
  entryHref,
  HERE_HREF,
  lengthText,
  ROLE,
  STAFF_PATH,
  today,
  whenText,
  type Entry,
  type Person,
  type Role,
} from './model';

interface Named {
  readonly staffId: string;
  readonly name: string;
  readonly role: Role;
}
type Stay = Named & Entry;
type Due = Named & { readonly from: string; readonly to: string };
export interface Here {
  readonly here: readonly Stay[];
  readonly late: readonly Due[];
  readonly later: readonly Due[];
  readonly absent: readonly Due[];
  readonly left: readonly Stay[];
  readonly forgot: readonly Stay[];
}

/** Nobody does anything when a shift begins, so what is late is asked for again. */
const AGAIN_MS = 60_000;

export default function HereScreen({ canChange, canFinish, rest }: ScreenProps) {
  const [page, id] = rest.split('/');
  if (page === 'new') return <AddEntry day={id ?? today()} canChange={canChange} />;
  if (page === 'entry' && id) return <EntryPage key={id} id={id} canChange={canFinish} />;
  if (page === 'hours') return <HoursPage />;
  if (page === 'file') return <FilePage canChange={canChange} />;
  if (page === 'day' && id && /^\d{4}-\d\d-\d\d$/.test(id)) {
    return <PastDay key={id} day={id} canChange={canChange} />;
  }
  return <Now canChange={canChange} />;
}

/** The day at the top, and adding an entry to it. */
const Top = ({ day, canChange }: { day: string; canChange: boolean }) => (
  <div className="flex flex-wrap items-center justify-between gap-2">
    <input
      type="date"
      aria-label="Day"
      value={day}
      max={today()}
      onChange={(e) => {
        if (e.target.value !== '') window.location.hash = dayHref(e.target.value);
      }}
      className={DATE}
    />
    {canChange && (
      <a href={`${HERE_HREF}/new/${day}`} className={SECOND}>
        Add entry
      </a>
    )}
  </div>
);

function Now({ canChange }: { canChange: boolean }) {
  const { data, error, reload } = useServer<Here>(`${STAFF_PATH}/here`, {
    ...{ live: true, liveEveryMs: 3_000 },
  });
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') reload({ background: true });
    }, AGAIN_MS);
    return () => clearInterval(timer);
  }, [reload]);
  return (
    <div className={PAGE}>
      <PageHeader title="Who is here" />
      <Top day={today()} canChange={canChange} />
      {data ? <Lists {...data} /> : <Waiting error={error} reload={() => reload()} />}
      <ul className={LIST}>
        <Link href={`${HERE_HREF}/hours`}>Hours by month</Link>
        {canChange && (
          <Link href={`${HERE_HREF}/file`}>Add entries from a fingerprint machine</Link>
        )}
      </ul>
    </div>
  );
}

const Link = ({ href, children }: { href: string; children: ReactNode }) => (
  <li>
    <a href={href} className={`${ROW} text-label-lg text-primary`}>
      {children}
    </a>
  </li>
);

function Lists({ here, late, later, absent, left, forgot }: Here) {
  return (
    <>
      <Group
        title="Did not check out"
        count={forgot.length}
        note="Their hours count once you add when they left."
      >
        {forgot.map((one) => (
          <Line
            key={one.id}
            href={entryHref(one.id)}
            name={one.name}
            under={`In ${whenText(one.inAt)}`}
            end={<span className="text-label-lg text-primary">Fix</span>}
          />
        ))}
      </Group>
      <Group title="Late" count={late.length}>
        {late.map((one) => (
          <Line
            key={`${one.staffId} ${one.from}`}
            name={one.name}
            under={ROLE[one.role]}
            end={
              <span className="flex items-center gap-1.5 text-label-lg text-secondary">
                <TriangleAlert aria-hidden className="size-4" />
                Due {clockText(one.from)}
              </span>
            }
          />
        ))}
      </Group>
      {here.length === 0 ? (
        <Empty title="Nobody is checked in" />
      ) : (
        <Group title="Here now" count={here.length}>
          {here.map((one) => (
            <Line
              key={one.id}
              href={entryHref(one.id)}
              name={one.name}
              under={ROLE[one.role]}
              end={`Since ${clockText(one.inAt)}`}
            />
          ))}
        </Group>
      )}
      <Group title="Later today" count={later.length}>
        {later.map((one) => (
          <Line
            key={`${one.staffId} ${one.from}`}
            name={one.name}
            under={ROLE[one.role]}
            end={`From ${clockText(one.from)}`}
          />
        ))}
      </Group>
      <Group title="Did not come" count={absent.length}>
        {absent.map((one) => (
          <Line
            key={`${one.staffId} ${one.from}`}
            name={one.name}
            under={ROLE[one.role]}
            end={`${clockText(one.from)} to ${clockText(one.to)}`}
          />
        ))}
      </Group>
      <Group title="Left" count={left.length}>
        {left.map((one) => (
          <StayLine key={one.id} stay={one} name={one.name} />
        ))}
      </Group>
    </>
  );
}

function StayLine({ stay, name }: { stay: Entry; name: string }) {
  const { inAt, outAt } = stay;
  return (
    <Line
      href={entryHref(stay.id)}
      name={name}
      under={outAt === null ? `In ${clockText(inAt)}` : `${clockText(inAt)} to ${clockText(outAt)}`}
      end={
        outAt === null ? (
          <span className="text-secondary">No check-out</span>
        ) : (
          lengthText(minutesOf(new Date(inAt), new Date(outAt)))
        )
      }
    />
  );
}

function PastDay({ day, canChange }: { day: string; canChange: boolean }) {
  const { data, error, reload } = useServer<{ entries: Entry[]; people: Person[] }>(
    `${STAFF_PATH}/days?day=${day}`,
    { live: true, liveEveryMs: 3_000 },
  );
  const name = new Map(data?.people.map((one) => [one.id, one.name]));
  return (
    <div className={PAGE}>
      <PageHeader title={dateText(day)} back={HERE_HREF} />
      <Top day={day} canChange={canChange} />
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : data.entries.length === 0 ? (
        <Empty title="Nobody was checked in on this day" />
      ) : (
        <ul className={LIST}>
          {data.entries.map((one) => (
            <StayLine key={one.id} stay={one} name={name.get(one.staffId) ?? 'Somebody'} />
          ))}
        </ul>
      )}
    </div>
  );
}
