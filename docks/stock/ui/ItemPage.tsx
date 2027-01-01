import { callServer, leaveTo, useOnline, useServer } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Field, PageHeader, Select, useToast } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { amountText, numberText, readAmount, sameKind, UNITS, unitText, type Unit } from '../rules';
import {
  Foot,
  Group,
  Hint,
  Line,
  NeedsInternet,
  PAGE,
  post,
  Problem,
  problemText,
  SECOND,
  useRecordId,
  useWork,
  Waiting,
} from './common';
import { ITEMS_PATH, LIST_HREF, PURCHASES_HREF, whenText, type Item } from './model';
import { LowMark } from './StockScreen';

const UNIT_NAMES: Readonly<Record<Unit, string>> = {
  kg: 'Kilograms (kg)',
  g: 'Grams (g)',
  l: 'Litres (L)',
  ml: 'Millilitres (ml)',
  piece: 'Pieces',
};
export const unitOptions = (units: readonly Unit[] = UNITS) =>
  units.map((value) => ({ value, label: UNIT_NAMES[value] }));

interface Typed {
  readonly name: string;
  readonly unit: Unit;
  readonly low: string;
}
/** Undefined while something is missing or wrong. */
function read({ name, unit, low }: Typed) {
  const mark = low.trim() === '' ? null : readAmount(low, unit);
  if (name.trim() === '' || mark === undefined) return undefined;
  return { name: name.trim(), unit, low: mark };
}

function ItemFields({
  typed,
  units,
  onChange,
}: {
  typed: Typed;
  units?: readonly Unit[];
  onChange: (typed: Typed) => void;
}) {
  const wrong = typed.low.trim() !== '' && readAmount(typed.low, typed.unit) === undefined;
  return (
    <>
      <Field
        label="Name"
        maxLength={80}
        autoComplete="off"
        value={typed.name}
        onChange={(e) => onChange({ ...typed, name: e.target.value })}
      />
      <Select
        label="Counted in"
        value={typed.unit}
        options={unitOptions(units)}
        onChange={(unit) => onChange({ ...typed, unit })}
      />
      <Field
        label={`Tell me when this much is left, in ${unitText(typed.unit)}`}
        hint="Leave it empty if you do not want to be told."
        inputMode="decimal"
        autoComplete="off"
        maxLength={14}
        value={typed.low}
        onChange={(e) => onChange({ ...typed, low: e.target.value })}
        {...(wrong ? { error: 'Type a number, such as 2.5' } : {})}
      />
    </>
  );
}

export function NewItem() {
  const [typed, setTyped] = useState<Typed>({ name: '', unit: 'kg', low: '' });
  const [now, setNow] = useState('');
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const amount = now.trim() === '' ? null : readAmount(now, typed.unit);
  const item = read(typed);
  const body = item && amount !== undefined ? { ...item, amount } : undefined;
  const save = () =>
    run(
      async () => {
        if (!body) return;
        setProblem(undefined);
        await post('/items', recordId(body), body);
        toast(`${body.name} added`);
        leaveTo(LIST_HREF);
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <div className={PAGE}>
      <PageHeader title="Add an item" back={LIST_HREF} />
      <ItemFields typed={typed} onChange={setTyped} />
      <Field
        label={`In stock now, in ${unitText(typed.unit)}`}
        hint="Leave it empty if you have not counted it."
        inputMode="decimal"
        autoComplete="off"
        maxLength={14}
        value={now}
        onChange={(e) => setNow(e.target.value)}
        {...(amount === undefined ? { error: 'Type a number, such as 2.5' } : {})}
      />
      <Problem text={problem} />
      <NeedsInternet />
      <Foot>
        <Button block busy={busy} disabled={!body || !online} onClick={() => void save()}>
          Add item
        </Button>
      </Foot>
    </div>
  );
}

interface Move {
  readonly id: string;
  readonly kind: 'bought' | 'taken_back' | 'counted' | 'wasted';
  readonly amount: number;
  readonly counted: number | null;
  readonly reason: string | null;
  readonly inCount: boolean;
  readonly purchaseId: string | null;
  readonly by: string | null;
  readonly at: string;
}
interface Story {
  readonly item: Item;
  readonly used: { readonly today: number; readonly week: number };
  readonly moves: readonly Move[];
  readonly total: number;
  readonly next: string | null;
}

const KIND: Readonly<Record<Move['kind'], string>> = {
  bought: 'Bought',
  taken_back: 'Purchase taken back',
  counted: 'Counted',
  wasted: 'Wasted',
};

export function ItemPage({
  id,
  items,
  canChange,
  manages,
  lists,
}: {
  id: string;
  items: readonly Item[];
  canChange: boolean;
  manages: boolean;
  lists: boolean;
}) {
  const { data, error, reload } = useServer<Story>(`${ITEMS_PATH}/${id}`, {
    ...{ live: true, liveEveryMs: 3_000 },
  });
  // What this device saved and did not send is only in the list.
  const item = items.find((one) => one.id === id) ?? data?.item;
  const [editing, setEditing] = useState(false);
  if (!item) {
    return (
      <div className={PAGE}>
        <PageHeader title="Stock" back={LIST_HREF} />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  const { unit } = item;
  if (editing && canChange && lists && !item.isArchived) {
    return <EditItem item={item} onDone={() => setEditing(false)} />;
  }
  return (
    <div className={PAGE}>
      <PageHeader title={item.name} back={LIST_HREF} />
      <section aria-label="Now" className="panel flex flex-col gap-4 p-4">
        <div>
          <p className="figure text-[3.25rem] leading-none">{amountText(item.amount, unit)}</p>
          <div className="mt-2">
            {item.isArchived ? (
              <Hint>This is not on the list any more.</Hint>
            ) : item.isLow ? (
              <LowMark item={item} />
            ) : (
              <Hint>
                {item.countedAt === null
                  ? 'Never counted'
                  : `Last counted ${whenText(item.countedAt)}`}
              </Hint>
            )}
          </div>
        </div>
        {canChange && !item.isArchived && (
          <div className="flex flex-wrap gap-2">
            <a href={`${LIST_HREF}/count/${id}`} className={SECOND}>
              Count
            </a>
            <a href={`${LIST_HREF}/waste/${id}`} className={SECOND}>
              Record wastage
            </a>
            {lists && (
              <Button look="secondary" onClick={() => setEditing(true)}>
                Change item
              </Button>
            )}
          </div>
        )}
      </section>
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        <>
          {data.used.week !== 0 && (
            <Group title="Used by orders">
              <Line
                name="Today"
                end={<span className="text-label-lg">{amountText(data.used.today, unit)}</span>}
              />
              <Line
                name="Last 7 days"
                end={<span className="text-label-lg">{amountText(data.used.week, unit)}</span>}
              />
            </Group>
          )}
          <History story={data} unit={unit} linked={manages} />
        </>
      )}
    </div>
  );
}

function History({ story, unit, linked }: { story: Story; unit: Unit; linked: boolean }) {
  const [older, setOlder] = useState<readonly Move[]>([]);
  const [next, setNext] = useState(story.next);
  const { run, busy } = useWork();
  // Something new came in, and the pages begin elsewhere.
  useEffect(() => {
    setOlder([]);
    setNext(story.next);
  }, [story]);
  const more = () =>
    run(async () => {
      const page = await callServer<Story>(`${ITEMS_PATH}/${story.item.id}?after=${next}`);
      setOlder([...older, ...page.moves]);
      setNext(page.next);
    });
  return (
    <>
      <Group title="History" count={story.total}>
        {[...story.moves, ...older].map((one) => (
          <Line
            key={one.id}
            {...(linked && one.purchaseId !== null
              ? { href: `${PURCHASES_HREF}/p/${one.purchaseId}` }
              : {})}
            name={
              one.counted === null ? KIND[one.kind] : `Counted ${amountText(one.counted, unit)}`
            }
            under={[
              whenText(one.at) + (one.by === null ? '' : `, by ${one.by}`),
              one.reason,
              one.inCount ? 'Counted since, so it changed nothing' : null,
            ]
              .filter((text) => text !== null)
              .join('. ')}
            end={
              <span className={one.inCount ? 'text-on-surface-variant' : 'text-label-lg'}>
                {one.amount > 0 ? '+' : ''}
                {amountText(one.amount, unit)}
              </span>
            }
          />
        ))}
      </Group>
      {next !== null && (
        <Button look="secondary" busy={busy} onClick={() => void more()}>
          Show older
        </Button>
      )}
    </>
  );
}

function EditItem({ item, onDone }: { item: Item; onDone: () => void }) {
  const [typed, setTyped] = useState<Typed>({
    ...{ name: item.name, unit: item.unit },
    low: item.low === null ? '' : numberText(item.low, item.unit),
  });
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const body = read(typed);
  const send = (path: string, what: object, done: string, to?: string) =>
    run(
      async () => {
        setProblem(undefined);
        await post(path, recordId({ path, what }), what);
        toast(done);
        if (to === undefined) onDone();
        else leaveTo(to);
      },
      (error) => {
        setAsking(false);
        setProblem(problemText(error));
      },
    );
  return (
    <div className={PAGE}>
      <PageHeader title={`Change ${item.name}`} back={onDone} />
      <ItemFields
        typed={typed}
        units={UNITS.filter((one) => sameKind(one, item.unit))}
        onChange={setTyped}
      />
      <Problem text={problem} />
      <NeedsInternet />
      <Button look="quiet" disabled={!online} onClick={() => setAsking(true)}>
        Take off the list
      </Button>
      <Foot>
        <Button look="secondary" onClick={onDone}>
          Go back
        </Button>
        <Button
          busy={busy}
          disabled={!body || !online}
          onClick={() => body && void send(`/items/${item.id}`, body, 'Item changed')}
        >
          Save item
        </Button>
      </Foot>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title={`Take ${item.name} off the list?`}
        actions={
          <>
            <Button look="secondary" onClick={() => setAsking(false)}>
              Keep it
            </Button>
            <Button
              look="danger"
              busy={busy}
              onClick={() =>
                void send(
                  `/items/${item.id}/archive`,
                  {},
                  `${item.name} is off the list`,
                  LIST_HREF,
                )
              }
            >
              Take it off
            </Button>
          </>
        }
      >
        <p>It also leaves the recipes that use it. Its history and purchases stay.</p>
      </Dialog>
    </div>
  );
}
