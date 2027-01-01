import { leaveTo, useOnline, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Empty, Field, PageHeader, Select, useToast } from '@flicker/ui';
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { KINDS, MOST_SIZES, type DrinkKind } from '../rules';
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
  useRecordId,
  useWork,
  Waiting,
} from './common';
import {
  DRINKS_HREF,
  KIND_NAMES,
  readPercent,
  readRupees,
  readWhole,
  rupees,
  rupeesTyped,
  type Drink,
} from './model';
import { useBar } from './now';

/** What the bar sells, in which sizes, at what price and tax. */
export default function DrinksScreen({ canChange, rest }: ScreenProps) {
  const { data, error, reload } = useBar();
  const [page = '', id = ''] = rest.split('/');
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Drinks" {...(page === '' ? {} : { back: DRINKS_HREF })} />
        <Waiting error={error} reload={reload} />
      </div>
    );
  }
  const drink = data.drinks.find((one) => one.id === id);
  if (canChange && (page === 'new' || drink)) {
    const last = data.drinks.at(-1);
    return (
      <EditDrink
        key={id}
        drink={drink}
        usualTax={last?.taxBp}
        names={data.drinks}
        reload={reload}
      />
    );
  }
  return (
    <div className={PAGE}>
      <PageHeader title="Drinks" />
      {data.drinks.length === 0 && (
        <Empty title="No drinks yet">Add what you pour, with its sizes and prices.</Empty>
      )}
      {KINDS.map((kind) => {
        const shown = data.drinks.filter((one) => one.kind === kind);
        return (
          <Group key={kind} title={KIND_NAMES[kind]} count={shown.length}>
            {shown.map((one) => (
              <Line
                key={one.id}
                {...(canChange ? { href: `${DRINKS_HREF}/d/${one.id}` } : {})}
                name={one.name}
                under={one.sizes
                  .map((size) => `${size.name} ${rupees(size.pricePaise)}`)
                  .join(', ')}
                end={<span className="text-caption">Tax {one.taxBp / 100}%</span>}
              />
            ))}
          </Group>
        );
      })}
      {canChange && (
        <Foot>
          <Button block onClick={() => leaveTo(`${DRINKS_HREF}/new`)}>
            Add a drink
          </Button>
        </Foot>
      )}
    </div>
  );
}

interface TypedSize {
  readonly id: string;
  readonly name: string;
  readonly ml: string;
  readonly price: string;
}
const size = (name: string, ml: string): TypedSize => ({
  ...{ id: crypto.randomUUID(), name, ml, price: '' },
});
/** What is usual, so that most of it need not be typed. */
const USUAL: Readonly<Record<DrinkKind, { bottle: string; sizes: readonly [string, string][] }>> = {
  spirit: {
    bottle: '750',
    sizes: [
      ['Peg', '30'],
      ['Large', '60'],
    ],
  },
  beer: { bottle: '650', sizes: [['Bottle', '650']] },
  wine: {
    bottle: '750',
    sizes: [
      ['Glass', '150'],
      ['Bottle', '750'],
    ],
  },
  other: { bottle: '', sizes: [['Glass', '']] },
};
const ofKind = (kind: DrinkKind) => ({
  bottle: USUAL[kind].bottle,
  sizes: USUAL[kind].sizes.map(([name, ml]) => size(name, ml)),
});

function EditDrink({
  drink,
  usualTax,
  names,
  reload,
}: {
  drink: Drink | undefined;
  usualTax: number | undefined;
  names: readonly Drink[];
  reload: () => void;
}) {
  const [id] = useState(() => drink?.id ?? crypto.randomUUID());
  const [name, setName] = useState(drink?.name ?? '');
  const [kind, setKind] = useState<DrinkKind>(drink?.kind ?? 'spirit');
  const startTax = drink?.taxBp ?? usualTax;
  const [tax, setTax] = useState(startTax === undefined ? '' : String(startTax / 100));
  const [form, setForm] = useState(() =>
    drink
      ? {
          bottle: drink.bottleMl === null ? '' : String(drink.bottleMl),
          sizes: drink.sizes.map((one): TypedSize => ({
            ...{ id: one.id, name: one.name, ml: one.ml === null ? '' : String(one.ml) },
            price: rupeesTyped(one.pricePaise),
          })),
        }
      : ofKind('spirit'),
  );
  const [isAsking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();

  const taxBp = readPercent(tax);
  const hasBottle = form.bottle.trim() !== '';
  const bottleMl = hasBottle ? readWhole(form.bottle, 100_000) : null;
  const sizes = form.sizes.map((one) => ({
    ...{ id: one.id, name: one.name.trim() },
    ml: one.ml.trim() === '' ? null : readWhole(one.ml, 100_000),
    pricePaise: readRupees(one.price),
  }));
  const isTwice =
    new Set(sizes.map((one) => one.name.toLowerCase())).size !== sizes.length ||
    names.some((one) => one.id !== id && one.name.toLowerCase() === name.trim().toLowerCase());
  const mlProblem = (ml: number | null | undefined) => {
    if (ml === undefined || ml === 0) return 'A whole number of ml';
    if (ml === null) return hasBottle ? 'How much of the bottle' : undefined;
    return bottleMl && ml > bottleMl ? 'More than the bottle' : undefined;
  };
  const isGood =
    name.trim() !== '' &&
    taxBp !== undefined &&
    bottleMl !== undefined &&
    bottleMl !== 0 &&
    !isTwice &&
    sizes.every(
      (one) => one.name !== '' && one.pricePaise !== undefined && mlProblem(one.ml) === undefined,
    );

  const change = (at: number, what: Partial<TypedSize>) =>
    setForm({
      ...form,
      sizes: form.sizes.map((one, n) => (n === at ? { ...one, ...what } : one)),
    });
  const send = (path: string, body: object, done: string) =>
    run(
      async () => {
        setProblem(undefined);
        await post(path, recordId({ path, body }), body);
        reload();
        toast(done);
        leaveTo(DRINKS_HREF);
      },
      (error) => {
        setAsking(false);
        setProblem(problemText(error));
      },
    );
  return (
    <div className={PAGE}>
      <PageHeader title={drink ? `Change ${drink.name}` : 'Add a drink'} back={DRINKS_HREF} />
      <div className="flex flex-col gap-3">
        <Field
          label="Name"
          maxLength={80}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Select
          label="What it is"
          value={kind}
          options={KINDS.map((value) => ({ value, label: KIND_NAMES[value] }))}
          onChange={(next) => {
            setKind(next);
            if (!drink && form.sizes.every((one) => one.price === '')) setForm(ofKind(next));
          }}
        />
        <Field
          label="State tax on it, in percent"
          hint="The rate your state asks from a bar. Your accountant or excise office knows it. Type 0 for none."
          inputMode="decimal"
          autoComplete="off"
          maxLength={6}
          value={tax}
          onChange={(e) => setTax(e.target.value)}
          {...(tax.trim() !== '' && taxBp === undefined
            ? { error: 'Type a number, such as 20 or 12.5' }
            : {})}
        />
        <Field
          label="One bottle, can or keg holds, in ml"
          hint="Leave it empty for what has no bottle of its own, such as a cocktail."
          inputMode="numeric"
          autoComplete="off"
          maxLength={7}
          value={form.bottle}
          onChange={(e) => setForm({ ...form, bottle: e.target.value })}
          {...(bottleMl === undefined || bottleMl === 0
            ? { error: 'Type a whole number, such as 750' }
            : {})}
        />
      </div>
      <section aria-label="Sizes" className="flex flex-col gap-2">
        <h2 className="text-title">Sizes</h2>
        <ul className="panel-rows divide-y divide-outline-variant">
          {form.sizes.map((one, n) => {
            const wrongMl = mlProblem(sizes[n]?.ml);
            const label = one.name.trim() || `size ${n + 1}`;
            return (
              <li key={one.id} className="flex items-start gap-2 px-4 py-3">
                <div className="grid grow grid-cols-[1fr_5rem_6rem] gap-2">
                  <Field
                    label="Size"
                    maxLength={40}
                    autoComplete="off"
                    value={one.name}
                    onChange={(e) => change(n, { name: e.target.value })}
                  />
                  <Field
                    label="ml"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={7}
                    value={one.ml}
                    onChange={(e) => change(n, { ml: e.target.value })}
                    {...(wrongMl ? { error: wrongMl } : {})}
                  />
                  <Field
                    label="Price"
                    prefix="₹"
                    inputMode="decimal"
                    autoComplete="off"
                    maxLength={10}
                    value={one.price}
                    onChange={(e) => change(n, { price: e.target.value })}
                    {...(one.price.trim() !== '' && sizes[n]?.pricePaise === undefined
                      ? { error: 'Such as 180' }
                      : {})}
                  />
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${label}`}
                  disabled={form.sizes.length === 1}
                  onClick={() =>
                    setForm({ ...form, sizes: form.sizes.filter((other) => other !== one) })
                  }
                  className="mt-5 grid size-touch shrink-0 place-items-center rounded disabled:opacity-40"
                >
                  <X aria-hidden className="size-5" />
                </button>
              </li>
            );
          })}
        </ul>
        {form.sizes.length < MOST_SIZES && (
          <Button
            look="quiet"
            onClick={() => setForm({ ...form, sizes: [...form.sizes, size('', '')] })}
          >
            <Plus aria-hidden className="size-5" /> Add a size
          </Button>
        )}
        {isTwice && <Hint>Each name can be there once.</Hint>}
      </section>
      <Problem text={problem} />
      <NeedsInternet />
      {drink && (
        <Button look="quiet" disabled={!online} onClick={() => setAsking(true)}>
          Take off the list
        </Button>
      )}
      <Foot>
        <Button
          block
          busy={busy}
          disabled={!isGood || !online}
          onClick={() =>
            void send(
              `/drinks/${id}`,
              { name: name.trim(), kind, taxBp, bottleMl, sizes },
              drink ? 'Drink changed' : 'Drink added',
            )
          }
        >
          Save drink
        </Button>
      </Foot>
      <Dialog
        open={isAsking}
        onClose={() => setAsking(false)}
        title={`Take ${drink?.name} off the list?`}
        actions={
          <>
            <Button look="secondary" onClick={() => setAsking(false)}>
              Keep it
            </Button>
            <Button
              look="danger"
              busy={busy}
              onClick={() =>
                void send(`/drinks/${id}/archive`, {}, `${drink?.name} is off the list`)
              }
            >
              Take it off
            </Button>
          </>
        }
      >
        <p>It can no longer be poured. Open tabs, bills and the count of its bottles stay.</p>
      </Dialog>
    </div>
  );
}
