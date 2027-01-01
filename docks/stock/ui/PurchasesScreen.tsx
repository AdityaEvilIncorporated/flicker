import { callServer, leaveTo, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Empty, Field, PageHeader, Select, Sheet, useToast } from '@flicker/ui';
import { useEffect, useId, useState } from 'react';
import { amountText, numberText, readAmount, unitText, type Unit } from '../rules';
import {
  Foot,
  Group,
  Line,
  LIST,
  NeedsInternet,
  PAGE,
  post,
  Problem,
  problemText,
  ROW,
  SECOND,
  useRecordId,
  useWork,
  Waiting,
  Why,
} from './common';
import { unitOptions } from './ItemPage';
import {
  dayText,
  itemHref,
  ITEMS_PATH,
  PURCHASES_HREF,
  readRupees,
  rupees,
  STOCK_PATH,
  today,
  whenText,
  type Item,
  type Items,
} from './model';

interface Purchase {
  readonly id: string;
  readonly supplier: string;
  readonly billNumber: string | null;
  readonly day: string;
  readonly totalPaise: number;
  readonly isTakenBack: boolean;
}
interface Purchases {
  readonly purchases: readonly Purchase[];
  readonly total: number;
  readonly next: string | null;
}
const PATH = `${STOCK_PATH}/purchases`;
const WHY = ['Typed twice', 'Wrong amounts', 'Goods went back'] as const;

export default function PurchasesScreen({ canChange, canFinish, rest }: ScreenProps) {
  const [page, id] = rest.split('/');
  if (page === 'new' && canChange) return <NewPurchase />;
  if (page === 'p' && id) return <PurchasePage key={id} id={id} canTakeBack={canFinish} />;
  return <List canChange={canChange} />;
}

function List({ canChange }: { canChange: boolean }) {
  const { data, error, reload } = useServer<Purchases>(PATH, { live: true, liveEveryMs: 5_000 });
  const [older, setOlder] = useState<readonly Purchase[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const { run, busy } = useWork();
  useEffect(() => {
    setOlder([]);
    setNext(data?.next ?? null);
  }, [data]);
  const more = () =>
    run(async () => {
      const page = await callServer<Purchases>(`${PATH}?after=${next}`);
      setOlder([...older, ...page.purchases]);
      setNext(page.next);
    });
  return (
    <div className={PAGE}>
      <PageHeader title="Purchases" />
      {canChange && (
        <div>
          <a href={`${PURCHASES_HREF}/new`} className={SECOND}>
            Add a purchase
          </a>
        </div>
      )}
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : data.total === 0 ? (
        <Empty title="No purchases yet">What you buy adds to your stock.</Empty>
      ) : (
        <ul aria-label="Purchases" className={LIST}>
          {[...data.purchases, ...older].map((one) => (
            <Line
              key={one.id}
              href={`${PURCHASES_HREF}/p/${one.id}`}
              name={one.supplier}
              under={`${dayText(one.day)}${one.isTakenBack ? ', taken back' : ''}`}
              end={
                <span className={one.isTakenBack ? 'line-through' : 'text-label-lg'}>
                  {rupees(one.totalPaise)}
                </span>
              }
            />
          ))}
        </ul>
      )}
      {next !== null && (
        <Button look="secondary" busy={busy} onClick={() => void more()}>
          Show older
        </Button>
      )}
    </div>
  );
}

interface Saved extends Purchase {
  readonly by: string | null;
  readonly savedAt: string;
  readonly takenBack: {
    readonly at: string;
    readonly by: string | null;
    readonly reason: string;
  } | null;
  readonly lines: readonly {
    readonly id: string;
    readonly itemId: string;
    readonly name: string;
    readonly unit: Unit;
    readonly amount: number;
    readonly pricePaise: number;
  }[];
}

const byText = (by: string | null) => (by === null ? '' : ` by ${by}`);

function PurchasePage({ id, canTakeBack }: { id: string; canTakeBack: boolean }) {
  const { data, error, reload } = useServer<Saved>(`${PATH}/${id}`, { live: true });
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const takeBack = () =>
    run(
      async () => {
        if (!reason) return;
        setProblem(undefined);
        await post(`/purchases/${id}/take-back`, recordId({ reason }), { reason });
        setAsking(false);
        toast('Purchase taken back');
        reload();
      },
      (failed) => setProblem(problemText(failed)),
    );
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Purchase" back={PURCHASES_HREF} />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  return (
    <div className={PAGE}>
      <PageHeader title={data.supplier} back={PURCHASES_HREF} />
      <div>
        <p className="figure text-[2.5rem] leading-none">{rupees(data.totalPaise)}</p>
        <p className="mt-2 text-on-surface-variant">
          {dayText(data.day)}
          {data.billNumber !== null && `, bill ${data.billNumber}`}
        </p>
        <p className="text-on-surface-variant">
          Saved {whenText(data.savedAt)}
          {byText(data.by)}
        </p>
      </div>
      {data.takenBack && (
        <p role="status" className="rounded bg-secondary-container p-3 text-on-secondary-container">
          Taken back {whenText(data.takenBack.at)}
          {byText(data.takenBack.by)}: {data.takenBack.reason}
        </p>
      )}
      <Group title="Items">
        {data.lines.map((one) => (
          <Line
            key={one.id}
            href={itemHref(one.itemId)}
            name={one.name}
            under={amountText(one.amount, one.unit)}
            end={<span className="text-label-lg">{rupees(one.pricePaise)}</span>}
          />
        ))}
      </Group>
      {canTakeBack && !data.isTakenBack && (
        <>
          <NeedsInternet />
          <div>
            <Button look="secondary" disabled={!online} onClick={() => setAsking(true)}>
              Take back
            </Button>
          </div>
        </>
      )}
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Take this purchase back?"
        actions={
          <>
            <Button look="secondary" onClick={() => setAsking(false)}>
              Keep it
            </Button>
            <Button look="danger" busy={busy} disabled={!reason} onClick={() => void takeBack()}>
              Take back
            </Button>
          </>
        }
      >
        <p>Its items leave your stock again, unless they were counted since.</p>
        <Why usual={WHY} onChange={setReason} />
        <Problem text={problem} />
      </Dialog>
    </div>
  );
}

interface Draft {
  readonly key: string;
  readonly item: Item;
  readonly amount: number;
  readonly pricePaise: number;
}

function NewPurchase() {
  const items = useServer<Items>(ITEMS_PATH);
  const known = useServer<{ suppliers: string[] }>(`${STOCK_PATH}/suppliers`);
  const [supplier, setSupplier] = useState('');
  const [day, setDay] = useState(today);
  const [billNumber, setBillNumber] = useState('');
  const [lines, setLines] = useState<readonly Draft[]>([]);
  const [editing, setEditing] = useState<Draft | 'new'>();
  const [problem, setProblem] = useState<string>();
  const list = useId();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();

  const total = lines.reduce((sum, one) => sum + one.pricePaise, 0);
  const ready = supplier.trim() !== '' && day !== '' && lines.length > 0;
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = {
          ...{ supplier: supplier.trim(), billNumber: billNumber.trim() || null, day },
          lines: lines.map(({ item, amount, pricePaise }) => ({
            ...{ itemId: item.id, amount, pricePaise },
          })),
        };
        const { id, countedSince } = await post<{ id: string; countedSince: string[] }>(
          ...(['/purchases', recordId(body), body] as const),
        );
        const [first, ...others] = countedSince;
        toast(
          first === undefined
            ? 'Purchase saved'
            : others.length === 0
              ? `Saved. ${first} was counted after that day, so its amount stays.`
              : `Saved. ${countedSince.length} items were counted after that day, so their amounts stay.`,
        );
        leaveTo(`${PURCHASES_HREF}/p/${id}`);
      },
      (error) => setProblem(problemText(error)),
    );

  return (
    <div className={PAGE}>
      <PageHeader title="Add a purchase" back={PURCHASES_HREF} />
      {!items.data ? (
        <Waiting error={items.error} reload={() => items.reload()} />
      ) : (
        <>
          <Field
            label="Supplier"
            maxLength={80}
            autoComplete="off"
            list={list}
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
          />
          <datalist id={list}>
            {known.data?.suppliers.map((one) => (
              <option key={one} value={one} />
            ))}
          </datalist>
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Day"
              type="date"
              max={today()}
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
            <Field
              label="Bill number"
              placeholder="Optional"
              maxLength={40}
              autoComplete="off"
              value={billNumber}
              onChange={(e) => setBillNumber(e.target.value)}
            />
          </div>
          <section aria-label="Items" className="flex flex-col gap-2">
            <h2 className="text-title">Items</h2>
            <ul className={LIST}>
              {lines.map((one) => (
                <li key={one.key}>
                  <button type="button" className={ROW} onClick={() => setEditing(one)}>
                    <span className="min-w-0 grow">
                      <span className="block text-label-lg break-words">{one.item.name}</span>
                      <span className="block text-caption text-on-surface-variant">
                        {amountText(one.amount, one.item.unit)}
                      </span>
                    </span>
                    <span className="shrink-0 text-label-lg">{rupees(one.pricePaise)}</span>
                  </button>
                </li>
              ))}
              <li>
                <button
                  type="button"
                  className={`${ROW} text-label-lg text-primary`}
                  onClick={() => setEditing('new')}
                >
                  Add an item
                </button>
              </li>
              {lines.length > 0 && (
                <li className={ROW}>
                  <span className="grow text-label-lg">Total</span>
                  <span className="figure text-[1.5rem]">{rupees(total)}</span>
                </li>
              )}
            </ul>
          </section>
          <Problem text={problem} />
          <NeedsInternet />
          <Foot>
            <Button block busy={busy} disabled={!ready || !online} onClick={() => void save()}>
              Save purchase
            </Button>
          </Foot>
          <Sheet
            open={editing !== undefined}
            onClose={() => setEditing(undefined)}
            title={editing === 'new' ? 'Add an item' : 'Change item'}
          >
            {editing !== undefined && (
              <LineForm
                items={items.data.items}
                line={editing === 'new' ? undefined : editing}
                onNewItem={() => items.reload()}
                onSave={(line) => {
                  setLines(
                    lines.some((one) => one.key === line.key)
                      ? lines.map((one) => (one.key === line.key ? line : one))
                      : [...lines, line],
                  );
                  setEditing(undefined);
                }}
                onRemove={(key) => {
                  setLines(lines.filter((one) => one.key !== key));
                  setEditing(undefined);
                }}
              />
            )}
          </Sheet>
        </>
      )}
    </div>
  );
}

const NEW = 'new';

/** One line of the bill. Something bought for the first time joins the list from here. */
function LineForm({
  items,
  line,
  onNewItem,
  onSave,
  onRemove,
}: {
  items: readonly Item[];
  line: Draft | undefined;
  onNewItem: () => void;
  onSave: (line: Draft) => void;
  onRemove: (key: string) => void;
}) {
  const [itemId, setItemId] = useState(line?.item.id ?? '');
  const [name, setName] = useState('');
  const [newUnit, setNewUnit] = useState<Unit>('kg');
  const [amountTyped, setAmount] = useState(line ? numberText(line.amount, line.item.unit) : '');
  const [priceTyped, setPrice] = useState(line ? String(line.pricePaise / 100) : '');
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const { run, busy } = useWork();

  const isNew = itemId === NEW;
  // One that was added a moment ago may not be in the list yet.
  const item =
    items.find((one) => one.id === itemId) ?? (line?.item.id === itemId ? line.item : undefined);
  const unit = isNew ? newUnit : item?.unit;
  const amount = unit && readAmount(amountTyped, unit);
  const pricePaise = readRupees(priceTyped);
  const ready =
    (isNew ? name.trim() !== '' : item !== undefined) && amount && pricePaise !== undefined;

  const save = () =>
    run(
      async () => {
        if (!amount || pricePaise === undefined) return;
        setProblem(undefined);
        let bought = item;
        if (isNew) {
          const body = { name: name.trim(), unit: newUnit, low: null, amount: null };
          const { id } = await post<{ id: string }>('/items', recordId(body), body);
          onNewItem();
          bought = { ...body, id, amount: 0, isLow: false, isArchived: false, countedAt: null };
        }
        if (bought)
          onSave({ key: line?.key ?? crypto.randomUUID(), item: bought, amount, pricePaise });
      },
      (error) => setProblem(problemText(error)),
    );

  return (
    <div className="flex flex-col gap-4">
      <Select
        label="What"
        value={itemId}
        options={[
          { value: '', label: 'Choose an item' },
          { value: NEW, label: 'Something new' },
          ...(item && !items.includes(item) ? [item] : []).map((one) => ({
            ...{ value: one.id, label: one.name },
          })),
          ...items.map((one) => ({ value: one.id, label: one.name })),
        ]}
        onChange={setItemId}
      />
      {isNew && (
        <>
          <Field
            label="Name"
            maxLength={80}
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Select
            label="Counted in"
            value={newUnit}
            options={unitOptions()}
            onChange={setNewUnit}
          />
        </>
      )}
      {unit && (
        <div className="grid grid-cols-2 gap-3">
          <Field
            label={`How much, in ${unitText(unit)}`}
            inputMode="decimal"
            autoComplete="off"
            maxLength={14}
            value={amountTyped}
            onChange={(e) => setAmount(e.target.value)}
            {...(amountTyped.trim() !== '' && !amount
              ? { error: 'Type a number, such as 2.5' }
              : {})}
          />
          <Field
            label="Price for all of it"
            prefix="₹"
            inputMode="decimal"
            autoComplete="off"
            maxLength={12}
            value={priceTyped}
            onChange={(e) => setPrice(e.target.value)}
            {...(priceTyped.trim() !== '' && pricePaise === undefined
              ? { error: 'Type a price, such as 120' }
              : {})}
          />
        </div>
      )}
      <Problem text={problem} />
      <div className="flex flex-wrap gap-2">
        {line && (
          <Button look="secondary" onClick={() => onRemove(line.key)}>
            Remove
          </Button>
        )}
        <Button className="grow" busy={busy} disabled={!ready} onClick={() => void save()}>
          {line ? 'Change item' : 'Add item'}
        </Button>
      </div>
    </div>
  );
}
