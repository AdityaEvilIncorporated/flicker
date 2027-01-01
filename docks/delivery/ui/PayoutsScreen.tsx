import {
  callServer,
  leaveTo,
  ServerError,
  useOnline,
  useServer,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Button, Dialog, Empty, Field, PageHeader, Select, TextArea, useToast } from '@flicker/ui';
import { useId, useState } from 'react';
import { MOST_LINES } from '../rules';
import {
  Foot,
  Group,
  Hint,
  Line,
  LIST,
  NeedsInternet,
  PAGE,
  Pick,
  post,
  Problem,
  problemText,
  SECOND,
  Sum,
  useRecordId,
  useWork,
  Waiting,
} from './common';
import {
  BOARD_HREF,
  dateText,
  daysText,
  DELIVERY_PATH,
  deliveryHref,
  PAYOUTS_HREF,
  rupees,
  today,
  type Payout,
} from './model';
import { guessColumns, readRows, readTyped, type Cells, type Columns } from './payout-file';

interface Payouts {
  readonly payouts: readonly (Pick<Payout, 'id' | 'app' | 'fromDay' | 'toDay'> & {
    readonly toCheck: number;
  })[];
  readonly total: number;
  readonly apps: readonly string[];
}
const many = (count: number, one: string, more = `${one}s`) =>
  `${count} ${count === 1 ? one : more}`;

/** What an app says it paid, beside the log. */
export default function PayoutsScreen({ canChange, rest }: ScreenProps) {
  const list = useServer<Payouts>(`${DELIVERY_PATH}/payouts`, { live: true, liveEveryMs: 5_000 });
  const [page = '', id = ''] = rest.split('/');
  if (page === 'one' && id !== '') return <PayoutPage key={id} id={id} canChange={canChange} />;
  if (page === 'new' && canChange) return <NewPayout apps={list.data?.apps ?? []} />;
  return (
    <div className={PAGE}>
      <PageHeader title="App payouts" back={BOARD_HREF} />
      {canChange && (
        <a href={`${PAYOUTS_HREF}/new`} className={`${SECOND} self-start`}>
          Check a payout
        </a>
      )}
      {!list.data ? (
        <Waiting error={list.error} reload={() => list.reload()} />
      ) : list.data.payouts.length === 0 ? (
        <Empty title="No payouts checked yet">
          Add the list an app sends with its payment, and see whether every order is in it.
        </Empty>
      ) : (
        <>
          <ul aria-label="Payouts" className={LIST}>
            {list.data.payouts.map((one) => (
              <Line
                key={one.id}
                href={`${PAYOUTS_HREF}/one/${one.id}`}
                name={one.app}
                under={daysText(one.fromDay, one.toDay)}
                end={one.toCheck === 0 ? 'All there' : `${one.toCheck} to check`}
              />
            ))}
          </ul>
          {list.data.total > list.data.payouts.length && (
            <Hint>
              The newest {list.data.payouts.length} of {list.data.total} are shown.
            </Hint>
          )}
        </>
      )}
    </div>
  );
}

function PayoutPage({ id, canChange }: { id: string; canChange: boolean }) {
  const { data, error, reload } = useServer<Payout>(`${DELIVERY_PATH}/payouts/${id}`, {
    ...{ live: true, liveEveryMs: 3_000 },
  });
  const [removing, setRemoving] = useState(false);
  const recordId = useRecordId();
  const toast = useToast();
  const { run, busy } = useWork();
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Payout" back={PAYOUTS_HREF} />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  const { missing, extra, different, same, app } = data;
  const count = missing.length + extra.length + different.length;
  const remove = () =>
    run(async () => {
      await post(`/payouts/${id}/remove`, recordId({ id }), {});
      toast('Payout removed');
      leaveTo(PAYOUTS_HREF);
    });
  return (
    <div className={PAGE}>
      <PageHeader title={app} back={PAYOUTS_HREF} />
      <div>
        <p className="text-title">
          {count === 0 ? 'Every order is there' : `${many(count, 'order')} to check`}
        </p>
        <Hint>
          {daysText(data.fromDay, data.toDay)}. {many(same, 'order')} the same on both sides.
        </Hint>
        {data.isRemoved && <Hint>This one was removed from the list.</Hint>}
      </div>
      <dl className="panel flex flex-col gap-1 p-4">
        <Sum name="Your log">{rupees(data.loggedPaise)}</Sum>
        <Sum name={`${app} says`}>{rupees(data.valuePaise)}</Sum>
        {data.paidPaise !== null && <Sum name="Paid to you">{rupees(data.paidPaise)}</Sum>}
      </dl>
      <Group
        title="Missing"
        count={missing.length}
        note={`In your log on these days, and not in the list of ${app}.`}
      >
        {missing.map((one) => (
          <Line
            key={one.id}
            href={deliveryHref(one.id)}
            name={one.number}
            under={dateText(one.day)}
            end={rupees(one.totalPaise)}
          />
        ))}
      </Group>
      <Group
        title="Different"
        count={different.length}
        note="The sums do not match. Neither is changed."
      >
        {different.map(({ logged, paid, expectedPaise }) => (
          <Line
            key={logged.id}
            href={deliveryHref(logged.id)}
            name={logged.number}
            under={
              logged.stage === 'cancelled'
                ? 'Cancelled in your log'
                : `Your log says ${rupees(expectedPaise)}`
            }
            end={rupees(paid.valuePaise)}
          />
        ))}
      </Group>
      <Group title="Extra" count={extra.length} note="In their list, and nowhere in your log.">
        {extra.map((one) => (
          <Line key={one.number} name={one.number} end={rupees(one.valuePaise)} />
        ))}
      </Group>
      {canChange && !data.isRemoved && (
        <Button look="secondary" className="self-start" onClick={() => setRemoving(true)}>
          Remove this payout
        </Button>
      )}
      <Dialog
        open={removing}
        onClose={() => setRemoving(false)}
        title="Remove this payout?"
        actions={
          <>
            <Button look="secondary" onClick={() => setRemoving(false)}>
              Keep it
            </Button>
            <Button look="danger" busy={busy} onClick={() => void remove()}>
              Remove
            </Button>
          </>
        }
      >
        <p>Your deliveries stay as they are.</p>
      </Dialog>
    </div>
  );
}

const WAYS = [
  { value: 'file', label: 'From a file' },
  { value: 'typed', label: 'Type it' },
] as const;
const MOST_BYTES = 2 * 1024 * 1024;
const WEEK_MS = 7 * 86_400_000;
const dayBefore = (ms: number) =>
  new Date(Date.now() + 330 * 60_000 - ms).toISOString().slice(0, 10);

function NewPayout({ apps }: { apps: readonly string[] }) {
  const [app, setApp] = useState('');
  const [fromDay, setFromDay] = useState(() => dayBefore(WEEK_MS));
  const [toDay, setToDay] = useState(() => dayBefore(86_400_000));
  const [way, setWay] = useState<'file' | 'typed'>('file');
  const [text, setText] = useState('');
  const [rows, setRows] = useState<readonly Cells[]>();
  const [columns, setColumns] = useState<Columns>();
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const [input, list] = [useId(), useId()];

  const read =
    way === 'typed' ? readTyped(text) : rows && columns ? readRows(rows, columns) : undefined;
  const lines = read?.lines ?? [];
  const tooMany = lines.length > MOST_LINES;
  const ready =
    app.trim() !== '' && fromDay !== '' && toDay >= fromDay && lines.length > 0 && !tooMany;

  const open = (file: File | undefined) =>
    run(
      async () => {
        if (!file) return;
        setRows(undefined);
        setColumns(undefined);
        setProblem(undefined);
        if (file.size > MOST_BYTES) return setProblem('The file is too large. Use at most 2 MB.');
        const answer = await callServer<{ rows: Cells[] }>(`${DELIVERY_PATH}/file/read`, {
          method: 'POST',
          body: new Blob([file], { type: 'application/octet-stream' }),
        });
        const found = guessColumns(answer.rows);
        if (!found) {
          return setProblem(
            'No orders were found. One row needs headings, such as Order ID and Order value.',
          );
        }
        setRows(answer.rows);
        setColumns(found);
      },
      (error) => {
        const body = error instanceof ServerError ? error.body : undefined;
        const message = (body as { refusal?: { message?: string } } | undefined)?.refusal?.message;
        setProblem(message ?? problemText(error));
      },
    );
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = { app: app.trim(), fromDay, toDay, lines };
        const id = recordId(body);
        await post('/payouts', id, body);
        toast('Payout saved');
        leaveTo(`${PAYOUTS_HREF}/one/${id}`);
      },
      (error) => setProblem(problemText(error)),
    );

  const heads = (rows && columns && rows[columns.head]?.cells) ?? [];
  const named = heads.flatMap((name, at) =>
    name.trim() === '' ? [] : [{ value: String(at), label: name.trim().slice(0, 60) }],
  );
  const column = (key: 'number' | 'value' | 'paid', label: string, none?: string) =>
    columns && (
      <Select
        label={label}
        value={String(columns[key])}
        options={[
          ...(none !== undefined || columns[key] < 0
            ? [{ value: '-1', label: none ?? 'Choose a column' }]
            : []),
          ...named,
        ]}
        onChange={(value) => setColumns({ ...columns, [key]: Number(value) })}
      />
    );

  return (
    <div className={PAGE}>
      <PageHeader title="Check a payout" back={PAYOUTS_HREF} />
      <Field
        label="App"
        autoComplete="off"
        maxLength={40}
        list={list}
        value={app}
        onChange={(e) => setApp(e.target.value)}
      />
      <datalist id={list}>
        {apps.map((one) => (
          <option key={one} value={one} />
        ))}
      </datalist>
      <div className="grid grid-cols-2 gap-3">
        <Field
          label="From"
          type="date"
          max={today()}
          value={fromDay}
          onChange={(e) => setFromDay(e.target.value)}
        />
        <Field
          label="To"
          type="date"
          max={today()}
          value={toDay}
          {...(toDay < fromDay ? { error: 'Before the first day' } : {})}
          onChange={(e) => setToDay(e.target.value)}
        />
      </div>
      <Pick label="How" value={way} options={WAYS} onChange={setWay} />
      {way === 'typed' ? (
        <TextArea
          label="Orders"
          hint="One on each line: its number, then the order value, such as 12AB7 280"
          rows={8}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      ) : (
        <div className="flex flex-col items-start gap-2">
          <label htmlFor={input} className={`${SECOND} cursor-pointer focus-within:outline-2`}>
            {rows ? 'Choose another file' : 'Choose a file'}
            <input
              id={input}
              type="file"
              accept=".csv,.xlsx,.txt,text/csv"
              className="sr-only"
              disabled={busy || !online}
              onChange={(e) => {
                void open(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
          <Hint>Excel or CSV, with one row for each order.</Hint>
        </div>
      )}
      {way === 'file' && columns && (
        <div className="grid gap-3 sm:grid-cols-3">
          {column('number', 'Order number')}
          {column('value', 'Order value')}
          {column('paid', 'Paid to you', 'Not in the file')}
        </div>
      )}
      {read && (way === 'file' || text.trim() !== '') && (
        <div role="status">
          <p>
            {many(lines.length, 'order')}, {rupees(lines.reduce((a, one) => a + one.valuePaise, 0))}
          </p>
          {read.unread.length > 0 && (
            <Hint>
              {rowsText(read.unread)} {read.unread.length === 1 ? 'is no order' : 'are no orders'}{' '}
              and {read.unread.length === 1 ? 'is' : 'are'} left out.
            </Hint>
          )}
          {read.twice.length > 0 && (
            <Hint>{rowsText(read.twice)} left out: the number came before.</Hint>
          )}
        </div>
      )}
      {tooMany && <Problem text={`Use at most ${MOST_LINES} orders at a time.`} />}
      <Problem text={problem} />
      <NeedsInternet />
      <Foot>
        <Button block busy={busy} disabled={!ready || !online} onClick={() => void save()}>
          Compare
        </Button>
      </Foot>
    </div>
  );
}

function rowsText(rows: readonly number[]): string {
  const shown = rows.slice(0, 5).join(', ');
  const more = rows.length > 5 ? ` and ${rows.length - 5} more` : '';
  return `${rows.length === 1 ? 'Line' : 'Lines'} ${shown}${more}`;
}
