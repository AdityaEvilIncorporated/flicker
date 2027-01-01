import { leaveTo, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, Field, PageHeader, Select, useToast } from '@flicker/ui';
import { Search, X } from 'lucide-react';
import { useState } from 'react';
import { numberText, readAmount, recipeCost, smallUnit, unitText } from '../rules';
import {
  Foot,
  Group,
  Hint,
  Line,
  LIST,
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
  ITEMS_PATH,
  nameKey,
  RECIPES_HREF,
  rupees,
  STOCK_PATH,
  type Item,
  type Items,
} from './model';

interface Part {
  readonly itemId: string;
  readonly amount: number;
}
interface Dish {
  readonly id: string;
  readonly name: string;
  readonly variantName: string | null;
  readonly category: string;
  readonly soldBy: 'piece' | 'weight';
  readonly pricePaise: number;
  readonly parts: readonly Part[];
}
interface Paid {
  readonly itemId: string;
  readonly amount: number;
  readonly pricePaise: number;
}
interface Recipes {
  readonly menuIsOn: boolean;
  readonly dishes: readonly Dish[];
  readonly paid: readonly Paid[];
}
type Prices = ReadonlyMap<string, Paid>;

const dishName = ({ name, variantName }: Dish) =>
  variantName === null ? name : `${name}, ${variantName}`;

export default function RecipesScreen({ canChange, rest }: ScreenProps) {
  const recipes = useServer<Recipes>(`${STOCK_PATH}/recipes`, { live: true, liveEveryMs: 5_000 });
  const items = useServer<Items>(ITEMS_PATH);
  const back = rest === '' ? {} : { back: RECIPES_HREF };
  if (!recipes.data || !items.data) {
    const failed = recipes.error ?? items.error;
    return (
      <div className={PAGE}>
        <PageHeader title="Recipes" {...back} />
        <Waiting
          error={failed}
          reload={() => {
            recipes.reload();
            items.reload();
          }}
        />
      </div>
    );
  }
  const { menuIsOn, dishes, paid } = recipes.data;
  const prices = new Map(paid.map((one) => [one.itemId, one]));
  if (!menuIsOn) {
    return (
      <div className={PAGE}>
        <PageHeader title="Recipes" {...back} />
        <Empty title="Recipes need the Menu">
          Turn on Menu to say what each dish uses. Counts and purchases work without it.
        </Empty>
      </div>
    );
  }
  if (rest !== '') {
    const dish = dishes.find((one) => one.id === rest);
    if (dish) {
      return (
        <Recipe
          key={dish.id}
          dish={dish}
          items={items.data.items}
          prices={prices}
          canChange={canChange}
        />
      );
    }
    return (
      <div className={PAGE}>
        <PageHeader title="Recipe" {...back} />
        <Empty title="This dish is not on the menu right now" />
      </div>
    );
  }
  return <List dishes={dishes} prices={prices} />;
}

function List({ dishes, prices }: { dishes: readonly Dish[]; prices: Prices }) {
  const [search, setSearch] = useState('');
  const found = dishes.filter((one) => nameKey(dishName(one)).includes(nameKey(search)));
  const categories = [...new Set(found.map((one) => one.category))];
  return (
    <div className={PAGE}>
      <PageHeader title="Recipes" />
      <Hint>
        An order takes what its dishes use out of your stock. A dish without a recipe takes nothing.
      </Hint>
      {dishes.length === 0 ? (
        <Empty title="No dish is on the menu right now" />
      ) : (
        <Field
          label="Find a dish"
          type="search"
          prefix={<Search aria-hidden className="size-5" />}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {categories.map((category) => (
        <Group key={category} title={category}>
          {found
            .filter((one) => one.category === category)
            .map((one) => {
              const cost = recipeCost(one.parts, prices);
              const count = one.parts.length;
              return (
                <Line
                  key={one.id}
                  href={`${RECIPES_HREF}/${one.id}`}
                  name={dishName(one)}
                  under={
                    count === 0 ? 'No recipe' : `Uses ${count} ${count === 1 ? 'item' : 'items'}`
                  }
                  {...(cost === null ? {} : { end: `Costs ${rupees(cost)}` })}
                />
              );
            })}
        </Group>
      ))}
      {dishes.length > 0 && found.length === 0 && <Hint>Nothing matches.</Hint>}
      <Hint>A dish with its own hours is here while it is on the menu.</Hint>
    </div>
  );
}

function Recipe({
  dish,
  items,
  prices,
  canChange,
}: {
  dish: Dish;
  items: readonly Item[];
  prices: Prices;
  canChange: boolean;
}) {
  const itemOf = (id: string) => items.find((one) => one.id === id);
  const [typed, setTyped] = useState(() =>
    dish.parts.flatMap(({ itemId, amount }) => {
      const item = itemOf(itemId);
      return item ? [{ itemId, text: numberText(amount, smallUnit(item.unit)) }] : [];
    }),
  );
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();

  const rows = typed.flatMap(({ itemId, text }) => {
    const item = itemOf(itemId);
    if (!item) return [];
    const unit = smallUnit(item.unit);
    return [{ item, unit, text, amount: readAmount(text, unit) }];
  });
  const parts = rows.flatMap(({ item, amount }) => (amount ? [{ itemId: item.id, amount }] : []));
  const isReady = parts.length === rows.length;
  const cost = isReady ? recipeCost(parts, prices) : null;
  const free = items.filter((one) => !typed.some((t) => t.itemId === one.id));
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        await post(`/recipes/${dish.id}`, recordId({ parts }), { parts });
        toast('Recipe saved');
        leaveTo(RECIPES_HREF);
      },
      (error) => setProblem(problemText(error)),
    );

  return (
    <div className={PAGE}>
      <PageHeader title={dishName(dish)} back={RECIPES_HREF} />
      <Hint>
        {dish.soldBy === 'weight' ? 'What 1 kg of it uses.' : 'What one of it uses.'} It counts from
        the next order on, and low stock never stops a sale.
      </Hint>
      {items.length === 0 ? (
        <Empty title="Your stock list is empty">Add items to it first.</Empty>
      ) : (
        <>
          {rows.length > 0 && (
            <ul aria-label="Uses" className={LIST}>
              {rows.map(({ item, unit, text, amount }) => (
                <li key={item.id} className="flex min-h-16 items-center gap-2 py-2 pl-4">
                  <span className="min-w-0 grow text-label-lg break-words">{item.name}</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={`${item.name}, in ${unitText(unit)}`}
                    aria-invalid={(text.trim() !== '' && !amount) || undefined}
                    disabled={!canChange}
                    maxLength={12}
                    value={text}
                    onChange={(e) =>
                      setTyped(
                        typed.map((one) =>
                          one.itemId === item.id ? { ...one, text: e.target.value } : one,
                        ),
                      )
                    }
                    className={`h-touch w-24 shrink-0 rounded border bg-surface-bright px-3 text-right text-body-lg ${
                      text.trim() !== '' && !amount ? 'border-error' : 'border-outline'
                    }`}
                  />
                  <span className="w-7 shrink-0 text-on-surface-variant">{unitText(unit)}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.name}`}
                    disabled={!canChange}
                    onClick={() => setTyped(typed.filter((one) => one.itemId !== item.id))}
                    className="grid size-touch shrink-0 place-items-center disabled:opacity-50"
                  >
                    <X aria-hidden className="size-5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {canChange && free.length > 0 && (
            <Select
              label="Add an item"
              value=""
              options={[
                { value: '', label: 'Choose an item' },
                ...free.map((one) => ({ value: one.id, label: one.name })),
              ]}
              onChange={(itemId) => itemId !== '' && setTyped([...typed, { itemId, text: '' }])}
            />
          )}
          <ul aria-label="Cost" className={LIST}>
            <Line
              name="What it costs you"
              under={
                cost === null && rows.length > 0
                  ? isReady
                    ? 'Known once each item was bought here'
                    : 'Fill in each amount'
                  : 'Going by what you paid last'
              }
              end={
                <span className="text-label-lg">{cost === null ? 'Not known' : rupees(cost)}</span>
              }
            />
            <Line
              name="What you sell it for"
              end={<span className="text-label-lg">{rupees(dish.pricePaise)}</span>}
            />
          </ul>
        </>
      )}
      <Problem text={problem} />
      {canChange && (
        <>
          <NeedsInternet />
          <Foot>
            <Button block busy={busy} disabled={!isReady || !online} onClick={() => void save()}>
              Save recipe
            </Button>
          </Foot>
        </>
      )}
    </div>
  );
}
