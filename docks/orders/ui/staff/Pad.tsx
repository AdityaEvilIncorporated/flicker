import { useOnline, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Empty, Sheet } from '@flicker/ui';
import { NotebookPen, PauseCircle, Phone, Search, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useCart, type CartControl } from './cart';
import {
  CARD,
  FOOT,
  Header,
  OldMenu,
  Pills,
  Problem,
  Reason,
  ROW,
  useFresh,
  Waiting,
  usePaidOnBill,
} from './common';
import {
  itemsText,
  menuPath,
  OPEN_HREF,
  orderHref,
  orderTitle,
  pieces,
  priceLine,
  rupees,
  taxWords,
  totalOf,
  weightText,
  type CartLine,
  type Item,
  type MenuCategory,
  type MenuItem,
  type Priced,
} from './model';
import type { Target } from './PadScreen';
import { PhoneOrder } from './PhoneOrder';
import { NewPreorder } from '../preorders/NewPreorder';
import { ChooseSheet, NoteSheet, Stepper, TypedForm } from './sheets';
import { useSend } from './send';

export interface PadProps {
  page: string;
  /** Restaurant and person, so that a cart is only ever theirs. */
  who: string;
  can: (permission: string) => boolean;
  menuOn: boolean;
  kitchenOn: boolean;
  base: string;
  target: Target;
}

/** One cart for each place the food can go, and another for quick sell. */
function cartKey(who: string, target: Target, page: string): string {
  if (target.kind === 'add') return `${who}/add/${target.order.orderId}`;
  if (target.kind === 'table') {
    return target.party ? `${who}/party/${target.party}` : `${who}/free/${target.tableId}`;
  }
  if (target.kind === 'practice') return `${who}/practice`;
  return `${who}/${page === 'quick' || page === 'preorder' ? page : 'counter'}`;
}

export function Pad(props: PadProps) {
  const { page, who, base, target, menuOn } = props;
  const cart = useCart(cartKey(who, target, page));
  // A phone order is a parcel, at parcel prices. A look at it changes nothing at the counter.
  const channel =
    target.kind === 'add' ? target.order.channel : page === 'phone' ? 'parcel' : cart.cart.channel;
  if (!menuOn) return <Pages {...props} cart={cart} categories={[]} kitchen={NO_KITCHEN} />;
  return <WithMenu key={`${base}/${channel}`} {...props} cart={cart} channel={channel} />;
}

const NO_KITCHEN = new Map<string, string>();

function WithMenu(props: PadProps & { cart: CartControl; channel: string }) {
  const { channel, kitchenOn } = props;
  const { data, error, loadedAt, reload } = useFresh<{ value?: { categories: MenuCategory[] } }>(
    menuPath(channel),
    { keep: true },
  );
  if (!data?.value) return <Waiting error={error} reload={reload} what="the menu" />;
  const shared = {
    ...props,
    categories: data.value.categories,
    reloadMenu: reload,
    kitchen: NO_KITCHEN,
  };
  return (
    <>
      <OldMenu since={loadedAt} />
      {kitchenOn ? <WithKitchen {...shared} /> : <Pages {...shared} />}
    </>
  );
}

interface Routing {
  categories: {
    stationId: string | null;
    items: { id: string; stationId: string | null }[];
  }[];
}

/** Who makes each item, shown under it. A nicety: the pad works the same if this does not load. */
function WithKitchen(props: PagesProps) {
  const routing = useFresh<Routing>('/api/docks/kitchen/routing');
  const stations = useFresh<{ stations: { id: string; name: string; main: boolean }[] }>(
    '/api/docks/kitchen/stations',
  );
  const names = new Map<string, string>();
  const byId = new Map(stations.data?.stations.map((s) => [s.id, s.name]));
  const main = stations.data?.stations.find((s) => s.main)?.id;
  for (const category of routing.data?.categories ?? []) {
    for (const item of category.items) {
      const name = byId.get(item.stationId ?? category.stationId ?? main ?? '');
      if (name) names.set(item.id, name);
    }
  }
  return <Pages {...props} kitchen={names} />;
}

type PagesProps = PadProps & {
  cart: CartControl;
  categories: MenuCategory[];
  reloadMenu?: () => void;
  kitchen: ReadonlyMap<string, string>;
};

function Pages(props: PagesProps) {
  const { page, cart, categories } = props;
  const items = useMemo(
    () =>
      new Map<string, Item>(
        categories.flatMap(({ categoryId, items: some }) =>
          some.map((i) => [i.itemId, { ...i, categoryId }] as const),
        ),
      ),
    [categories],
  );
  const lines = cart.cart.lines.map((l) => priceLine(l, items));
  const shared = { ...props, items, lines };
  return (
    // Nothing can be tapped while the cart is on its way.
    <fieldset disabled={cart.locked} className="contents">
      {page === 'cart' ? (
        <CartPage {...shared} />
      ) : page === 'quick' ? (
        <Quick key="quick" {...shared} />
      ) : page === 'phone' ? (
        <PhoneOrder {...shared} />
      ) : page === 'preorder' ? (
        <NewPreorder {...shared} />
      ) : (
        <Items {...shared} />
      )}
    </fieldset>
  );
}

export type PageProps = PagesProps & { items: ReadonlyMap<string, Item>; lines: Priced[] };

function titleOf(target: Target): string {
  if (target.kind === 'table') return target.name;
  if (target.kind === 'add') return `Add to ${orderTitle(target.order)}`;
  return target.kind === 'practice' ? 'Practice order' : 'Counter';
}

const backOf = (target: Target) =>
  target.kind === 'add'
    ? orderHref(target.order.orderId)
    : target.kind === 'table'
      ? '#/'
      : target.kind === 'practice'
        ? '#/setup'
        : undefined;

const needsChoice = (item: MenuItem) => item.variants.length > 0 || item.groups.length > 0;

/** Which sheet an item needs before it can go in the cart. */
export function usePick(cart: CartControl) {
  const [open, setOpen] = useState<MenuItem>();
  const pick = (item: MenuItem) => {
    if (item.soldBy === 'weight' || needsChoice(item)) return setOpen(item);
    cart.add({
      amount: { unit: 'piece', count: 1 },
      note: null,
      menu: { itemId: item.itemId, variantId: null, choices: [] },
    });
  };
  const add = (line: Omit<CartLine, 'lineId'>) => {
    cart.add(line);
    setOpen(undefined);
  };
  const close = () => setOpen(undefined);
  const sheet = open && <ChooseSheet item={open} onAdd={add} onClose={close} />;
  return { pick, sheet };
}

export function priceTag(item: MenuItem): string {
  if (item.soldBy === 'weight') {
    return `${rupees(item.unitPaise ?? item.variants[0]?.unitPaise ?? 0)} per kg`;
  }
  if (item.variants.length > 0) {
    return `from ${rupees(Math.min(...item.variants.map((v) => v.unitPaise)))}`;
  }
  return rupees(item.unitPaise ?? 0);
}

function Categories({
  categories,
  value,
  onChange,
}: {
  categories: MenuCategory[];
  value: string;
  onChange: (id: string) => void;
}) {
  if (categories.length < 2) return null;
  return (
    <Pills
      label="Category"
      value={value}
      onChange={onChange}
      options={[['', 'All'], ...categories.map((c) => [c.categoryId, c.name] as const)]}
    />
  );
}

/** Items matching the category and the search. */
export function useFind(categories: MenuCategory[]) {
  const [category, setCategory] = useState('');
  const [text, setText] = useState('');
  const wanted = text.trim().toLowerCase();
  const found = categories
    // A search looks everywhere.
    .filter((c) => wanted !== '' || category === '' || c.categoryId === category)
    .flatMap((c) => c.items)
    .filter((i) => i.name.toLowerCase().includes(wanted));
  return { category, setCategory, text, setText, found };
}

function Items(props: PageProps) {
  const { base, target, cart, lines, categories, menuOn, can, kitchen } = props;
  const find = useFind(categories);
  const { pick, sheet } = usePick(cart);
  const [typing, setTyping] = useState(false);
  const total = totalOf(lines);
  const counter = target.kind === 'counter';

  return (
    <>
      <Header
        {...(backOf(target) ? { back: backOf(target) as string } : {})}
        title={titleOf(target)}
        action={
          counter && (
            <span className="flex gap-2">
              {menuOn && (
                <a href={`${base}/quick`} className={LINK}>
                  <Zap aria-hidden className="size-4" />
                  Quick
                </a>
              )}
              {can('customers.use') && (
                <a href={`${base}/phone`} className={LINK}>
                  <Phone aria-hidden className="size-4" />
                  Phone
                </a>
              )}
            </span>
          )
        }
      />
      {target.kind === 'practice' && (
        <Reason>
          It goes the whole way, like a real one, and is marked as practice. It has no token and is
          never counted.
        </Reason>
      )}
      {!menuOn ? (
        <>
          <TypedForm onAdd={cart.add} />
          {lines.length > 0 && <Lines {...props} />}
        </>
      ) : (
        <>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-on-surface-variant"
            />
            <input
              type="search"
              aria-label="Find an item"
              placeholder="Find an item"
              value={find.text}
              onChange={(e) => find.setText(e.target.value)}
              className="h-touch w-full rounded border border-outline bg-surface-bright pr-3 pl-10 text-body-lg"
            />
          </div>
          <Categories categories={categories} value={find.category} onChange={find.setCategory} />
          {categories.length === 0 ? (
            <Empty title="Nothing on the menu right now">
              Add items in Menu, or check their hours.
            </Empty>
          ) : find.found.length === 0 ? (
            <p className="py-4 text-center text-on-surface-variant">No item has that name.</p>
          ) : (
            <ul
              aria-label="Items"
              className="panel-rows divide-y divide-outline-variant lg:grid lg:grid-cols-2 lg:gap-x-8 lg:px-4"
            >
              {find.found.map((item) => {
                const inCart = lines.filter((l) => l.line.menu?.itemId === item.itemId);
                const [first] = inCart;
                const plain = !needsChoice(item) && item.soldBy === 'piece' && inCart.length === 1;
                const station = kitchen.get(item.itemId);
                return (
                  <li key={item.itemId} className={`${ROW} lg:px-0`}>
                    <span className="min-w-0 grow">
                      <span className="block text-label-lg">{item.name}</span>
                      <span className="block text-on-surface-variant">
                        {priceTag(item)}
                        {station ? `, ${station}` : ''}
                      </span>
                    </span>
                    {item.soldOut ? (
                      <span className="text-label text-on-surface-variant">Sold out</span>
                    ) : plain && first && first.line.amount.unit === 'piece' ? (
                      <Stepper
                        count={first.line.amount.count}
                        name={item.name}
                        onChange={(n) => cart.setCount(first.line.lineId, n)}
                      />
                    ) : (
                      <Button
                        look="secondary"
                        aria-label={`Add ${item.name}`}
                        onClick={() => pick(item)}
                      >
                        {inCart.length > 0 ? `Add, ${pieces(inCart.map((l) => l.line))}` : 'Add'}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {can('prices.override') && (
            <Button look="quiet" onClick={() => setTyping(true)}>
              Add something not on the menu
            </Button>
          )}
        </>
      )}
      {sheet}
      <Sheet open={typing} onClose={() => setTyping(false)} title="Not on the menu">
        <TypedForm
          onAdd={(line) => {
            cart.add(line);
            setTyping(false);
          }}
        />
      </Sheet>
      {lines.length > 0 && (
        <div className={FOOT}>
          <Button
            block
            className="justify-between"
            onClick={() => (window.location.hash = `${base}/cart`)}
          >
            <span>
              {itemsText(pieces(cart.cart.lines))}, {rupees(total)}
            </span>
            <span>Review order</span>
          </Button>
        </div>
      )}
    </>
  );
}

const LINK = 'flex min-h-touch items-center gap-1 rounded bg-surface-high px-4 text-label-lg';

/** The lines of the cart, each with its count and note. */
export function Lines({ lines, cart }: Pick<PageProps, 'lines' | 'cart'>) {
  const [noting, setNoting] = useState<Priced>();
  return (
    <>
      <ul aria-label="Order" className={CARD}>
        {lines.map((l) => (
          <li key={l.line.lineId} className="flex flex-col gap-1 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <span className="text-body-lg">
                {l.name}
                {l.detail && <span className="block text-on-surface-variant">{l.detail}</span>}
                {l.line.note && <span className="block text-primary">Note: {l.line.note}</span>}
                {l.problem && (
                  <span role="alert" className="block text-error">
                    {l.problem}. Take it off to send.
                  </span>
                )}
              </span>
              <span className="text-label-lg">{l.paise === undefined ? '' : rupees(l.paise)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <Button
                look="quiet"
                className="-ml-4"
                icon={<NotebookPen aria-hidden className="size-4" />}
                aria-label={`Note for ${l.name}`}
                onClick={() => setNoting(l)}
              >
                Note
              </Button>
              {l.line.amount.unit === 'piece' && !l.problem ? (
                <Stepper
                  count={l.line.amount.count}
                  name={l.name}
                  onChange={(n) => cart.setCount(l.line.lineId, n)}
                />
              ) : (
                <span className="flex items-center gap-2">
                  {l.line.amount.unit === 'gram' && weightText(l.line.amount.grams)}
                  <Button
                    look="secondary"
                    aria-label={`Remove ${l.name}`}
                    onClick={() => cart.remove(l.line.lineId)}
                  >
                    Remove
                  </Button>
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
      {noting && (
        <NoteSheet
          name={noting.name}
          note={noting.line.note}
          onClose={() => setNoting(undefined)}
          onSave={(note) => {
            cart.setNote(noting.line.lineId, note);
            setNoting(undefined);
          }}
        />
      )}
    </>
  );
}

export function Total({ lines }: { lines: Priced[] }) {
  return (
    <p className="flex items-baseline justify-between text-title">
      <span>
        Total <span className="text-body text-on-surface-variant">{taxWords(lines)}</span>
      </span>
      <span className="figure text-display">{rupees(totalOf(lines))}</span>
    </p>
  );
}

const WAYS = [
  ['dine_in', 'Eat here'],
  ['parcel', 'Parcel'],
] as const;
/** Only while there is somebody to send it with: Delivery is on. */
const SENT = [...WAYS, ['delivery', 'Delivery']] as const;

function CartPage(props: PageProps) {
  const { base, target, cart, lines } = props;
  const { busy, sendOrder, problem } = useSend(props);
  const [holding, setHolding] = useState(false);
  const online = useOnline();
  const { isOn } = useSignedIn();
  const blocked = lines.length === 0 || lines.some((l) => l.paise === undefined);

  if (lines.length === 0) {
    return (
      <>
        <Header back={base} title={titleOf(target)} />
        <Empty title="Nothing picked yet" action={<a href={base}>Pick items</a>} />
      </>
    );
  }
  return (
    <>
      <Header
        back={base}
        title={titleOf(target)}
        action={
          target.kind !== 'add' &&
          target.kind !== 'practice' && (
            <Button
              look="secondary"
              icon={<PauseCircle aria-hidden className="size-5" />}
              disabled={blocked || !online}
              onClick={() => setHolding(true)}
            >
              Hold
            </Button>
          )
        }
      />
      {!online && target.kind !== 'add' && target.kind !== 'practice' && (
        <Reason>Holding an order needs the internet.</Reason>
      )}
      {(target.kind === 'counter' || target.kind === 'practice') && (
        <Pills
          label="Where it is eaten"
          value={cart.cart.channel}
          options={target.kind === 'counter' && isOn('delivery') ? SENT : WAYS}
          onChange={cart.setChannel}
        />
      )}
      <Lines {...props} />
      <Total lines={lines} />
      <div className={FOOT}>
        <Problem text={problem} />
        <Button block look="secondary" onClick={() => (window.location.hash = base)}>
          Add more
        </Button>
        <Button block busy={busy} disabled={blocked} onClick={() => void sendOrder()}>
          {target.kind === 'add'
            ? 'Add to order'
            : target.kind === 'practice'
              ? 'Send practice order'
              : 'Send order'}
        </Button>
      </div>
      <HoldSheet
        open={holding}
        busy={busy}
        onClose={() => setHolding(false)}
        onHold={(minutes) =>
          void sendOrder({
            draft: true,
            remindAt:
              minutes === null ? null : new Date(Date.now() + minutes * 60_000).toISOString(),
          })
        }
      />
    </>
  );
}

function HoldSheet({
  open,
  busy,
  onHold,
  onClose,
}: {
  open: boolean;
  busy: boolean;
  onHold: (minutes: number | null) => void;
  onClose: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="When should the kitchen make this?">
      <p className="text-on-surface-variant">
        The kitchen hears nothing until you open it in Orders and send it.
      </p>
      {[10, 15, 30].map((m) => (
        <Button key={m} look="secondary" busy={busy} onClick={() => onHold(m)}>
          Hold, remind in {m} minutes
        </Button>
      ))}
      <Button busy={busy} onClick={() => onHold(null)}>
        Hold until I send it
      </Button>
    </Sheet>
  );
}

/** Plain items as big tiles: tap, tap, take the money. */
function Quick(props: PageProps) {
  const { base, cart, lines, categories, can } = props;
  const plain = categories.map((c) => ({
    ...c,
    items: c.items.filter((i) => !needsChoice(i) && i.soldBy === 'piece'),
  }));
  const find = useFind(plain.filter((c) => c.items.length > 0));
  const { busy, sendOrder, problem } = useSend(props);
  const total = totalOf(lines);
  const blocked = lines.length === 0 || lines.some((l) => l.paise === undefined);
  // With Payments on, the money is taken on the bill, which is made after this.
  const onBill = usePaidOnBill();
  const takesMoney = can('payments.collect') && !onBill;
  return (
    <>
      <Header
        back={base}
        title="Quick sell"
        action={
          <a href={OPEN_HREF} className={LINK}>
            Orders
          </a>
        }
      />
      <Categories
        categories={plain.filter((c) => c.items.length > 0)}
        value={find.category}
        onChange={find.setCategory}
      />
      {find.found.length === 0 ? (
        <Empty title="No plain items">Items with sizes or add-ons are on the order pad.</Empty>
      ) : (
        <ul
          aria-label="Items"
          className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 lg:gap-3"
        >
          {find.found.map((item) => {
            const n = pieces(cart.cart.lines.filter((l) => l.menu?.itemId === item.itemId));
            return (
              <li key={item.itemId}>
                <button
                  type="button"
                  disabled={item.soldOut}
                  aria-pressed={n > 0}
                  onClick={() =>
                    cart.add({
                      amount: { unit: 'piece', count: 1 },
                      note: null,
                      menu: { itemId: item.itemId, variantId: null, choices: [] },
                    })
                  }
                  className={`flex min-h-24 w-full flex-col justify-between gap-2 rounded-lg p-3 text-left disabled:opacity-50 ${n ? 'bg-inverse-surface text-inverse-on-surface' : 'bg-surface-bright'}`}
                >
                  <span className="flex w-full justify-between gap-2 text-label-lg">
                    {item.name}
                    {n > 0 && <span>×{n}</span>}
                  </span>
                  <span className="figure text-heading">
                    {item.soldOut ? 'Sold out' : priceTag(item)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {lines.length > 0 && (
        <div className={FOOT}>
          <Problem text={problem} />
          <Button look="secondary" onClick={() => cart.reset()}>
            Clear
          </Button>
          <Button
            block
            busy={busy}
            disabled={blocked}
            onClick={() => void sendOrder(takesMoney ? { paid: true } : {})}
          >
            {takesMoney
              ? `Collect ${rupees(total)} ${taxWords(lines)}`
              : `Send order, ${rupees(total)}`}
          </Button>
        </div>
      )}
    </>
  );
}
