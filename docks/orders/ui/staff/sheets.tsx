import { Button, Field, Select, Sheet, TextArea } from '@flicker/ui';
import { parseRupees, priceForWeight } from '@flicker/money';
import { Delete, Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { rupees, weightText, type Amount, type CartLine, type MenuItem } from './model';

export function Stepper({
  count,
  name,
  onChange,
  min = 0,
}: {
  count: number;
  name: string;
  onChange: (count: number) => void;
  min?: number;
}) {
  const key = 'grid size-touch place-items-center rounded-md border border-outline';
  return (
    <span className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        className={key + ' disabled:opacity-40'}
        aria-label={`One less ${name}`}
        disabled={count <= min}
        onClick={() => onChange(count - 1)}
      >
        <Minus aria-hidden className="size-4" />
      </button>
      <span className="w-8 text-center text-label-lg" aria-label={`${count} of ${name}`}>
        {count}
      </span>
      <button
        type="button"
        className={key}
        aria-label={`One more ${name}`}
        onClick={() => onChange(count + 1)}
      >
        <Plus aria-hidden className="size-4" />
      </button>
    </span>
  );
}

const OPTION = 'flex min-h-touch items-center gap-3 rounded-md border px-3 text-left';
const picked = (on: boolean) =>
  on ? 'border-primary bg-primary-container text-on-primary-container' : 'border-outline-variant';

/** Size, add-ons and how many, for an item that has something to choose. */
export function ChooseSheet({
  item,
  onAdd,
  onClose,
}: {
  item: MenuItem;
  onAdd: (line: Omit<CartLine, 'lineId'>) => void;
  onClose: () => void;
}) {
  const [variantId, setVariant] = useState(
    () => item.variants.find((v) => !v.soldOut)?.variantId ?? null,
  );
  const [chosen, setChosen] = useState<Record<string, number>>({});
  const [count, setCount] = useState(1);

  const inGroup = (g: MenuItem['groups'][number]) =>
    g.choices.reduce((sum, c) => sum + (chosen[c.choiceId] ?? 0), 0);
  const missing = item.groups.find((g) => inGroup(g) < g.min);
  const unit =
    (item.variants.find((v) => v.variantId === variantId)?.unitPaise ?? item.unitPaise ?? 0) +
    item.groups
      .flatMap((g) => g.choices)
      .reduce((sum, c) => sum + c.unitPaise * (chosen[c.choiceId] ?? 0), 0);

  function toggle(g: MenuItem['groups'][number], choiceId: string) {
    setChosen((now) => {
      const without = (ids: readonly string[]) =>
        Object.fromEntries(Object.entries(now).filter(([id]) => !ids.includes(id)));
      if (now[choiceId]) return without([choiceId]);
      // Pick one: the new choice takes the old one's place.
      if (g.max === 1) return { ...without(g.choices.map((c) => c.choiceId)), [choiceId]: 1 };
      return inGroup(g) >= g.max ? now : { ...now, [choiceId]: 1 };
    });
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={item.name}
      actions={
        <Button
          block
          disabled={missing !== undefined || (item.variants.length > 0 && variantId === null)}
          onClick={() =>
            onAdd({
              amount: { unit: 'piece', count },
              note: null,
              menu: {
                itemId: item.itemId,
                variantId,
                choices: Object.entries(chosen).map(([choiceId, n]) => ({ choiceId, count: n })),
              },
            })
          }
        >
          {missing ? `Choose ${missing.name}` : `Add ${rupees(unit * count)}`}
        </Button>
      }
    >
      {item.variants.length > 0 && (
        <div role="group" aria-label="Size" className="flex flex-col gap-2">
          {item.variants.map((v) => (
            <button
              key={v.variantId}
              type="button"
              aria-pressed={variantId === v.variantId}
              disabled={v.soldOut}
              onClick={() => setVariant(v.variantId)}
              className={`${OPTION} disabled:opacity-50 ${picked(variantId === v.variantId)}`}
            >
              <span className="grow">{v.name}</span>
              <span>{v.soldOut ? 'Sold out' : rupees(v.unitPaise)}</span>
            </button>
          ))}
        </div>
      )}
      {item.groups.map((g) => (
        <div key={g.groupId} role="group" aria-label={g.name} className="flex flex-col gap-2">
          <p className="text-label">
            {g.name}
            <span className="text-on-surface-variant">
              {g.min > 0 ? ` · pick ${g.min === g.max ? g.min : `at least ${g.min}`}` : ''}
              {g.min === 0 && g.max > 1 ? ` · up to ${g.max}` : ''}
            </span>
          </p>
          {g.choices.map((c) => (
            <button
              key={c.choiceId}
              type="button"
              aria-pressed={Boolean(chosen[c.choiceId])}
              disabled={c.soldOut}
              onClick={() => toggle(g, c.choiceId)}
              className={`${OPTION} disabled:opacity-50 ${picked(Boolean(chosen[c.choiceId]))}`}
            >
              <span className="grow">{c.name}</span>
              <span>{c.soldOut ? 'Sold out' : c.unitPaise ? `+${rupees(c.unitPaise)}` : ''}</span>
            </button>
          ))}
        </div>
      ))}
      <div className="flex items-center justify-between">
        <span className="text-label">How many</span>
        <Stepper
          count={count}
          name={item.name}
          min={1}
          onChange={(n) => setCount(Math.min(999, n))}
        />
      </div>
    </Sheet>
  );
}

const WEIGHTS = [100, 250, 500, 1000];

export function WeighSheet({
  item,
  onAdd,
  onClose,
}: {
  item: MenuItem;
  onAdd: (line: Omit<CartLine, 'lineId'>) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const grams = Number(text);
  const unit = item.unitPaise ?? item.variants[0]?.unitPaise ?? 0;
  const price = grams > 0 ? priceForWeight(unit, grams) : 0;
  const press = (digits: string) =>
    setText((now) => {
      const next = `${now}${digits}`.replace(/^0+/, '');
      return Number(next) > 1_000_000 ? now : next;
    });
  const key = 'h-12 rounded-md border border-outline-variant bg-surface-bright text-heading';
  return (
    <Sheet
      open
      onClose={onClose}
      title={item.name}
      actions={
        <Button
          block
          disabled={!(grams > 0)}
          onClick={() =>
            onAdd({
              amount: { unit: 'gram', grams },
              note: null,
              menu: {
                itemId: item.itemId,
                variantId: item.variants[0]?.variantId ?? null,
                choices: [],
              },
            })
          }
        >
          {grams > 0 ? `Add ${rupees(price)}` : 'Enter the weight'}
        </Button>
      }
    >
      <p className="-mt-3 text-on-surface-variant">{rupees(unit)} per kg</p>
      <p
        role="status"
        className="flex justify-between rounded-md border border-outline-variant p-3 text-heading"
      >
        <span>{grams > 0 ? `${grams} g` : '0 g'}</span>
        <span className="text-primary">{rupees(price)}</span>
      </p>
      <div className="grid grid-cols-4 gap-2">
        {WEIGHTS.map((w) => (
          <button
            key={w}
            type="button"
            className={key + ' text-label-lg'}
            onClick={() => setText(String(w))}
          >
            {weightText(w)}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0'].map((d) => (
          <button key={d} type="button" className={key} onClick={() => press(d)}>
            {d}
          </button>
        ))}
        <button
          type="button"
          aria-label="Delete a digit"
          className={key + ' grid place-items-center'}
          onClick={() => setText((now) => now.slice(0, -1))}
        >
          <Delete aria-hidden className="size-5" />
        </button>
      </div>
    </Sheet>
  );
}

const HOW_MANY = Array.from({ length: 30 }, (_, i) => ({
  value: String(i + 1),
  label: String(i + 1),
}));

/** Something that is not on the menu, or everything while there is no menu. */
export function TypedForm({ onAdd }: { onAdd: (line: Omit<CartLine, 'lineId'>) => void }) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [count, setCount] = useState('1');
  const paise = price.trim() === '' ? null : parseRupees(price.trim());
  const priceOk = paise !== null && paise >= 0 && paise <= 10_000_000;
  const amount: Amount = { unit: 'piece', count: Number(count) };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim() || !priceOk) return;
        onAdd({ amount, note: null, typed: { name: name.trim(), unitPaise: paise } });
        setName('');
        setPrice('');
        setCount('1');
      }}
    >
      <Field label="Item" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      <div className="flex gap-3">
        <Field
          className="grow"
          label="Price for one"
          prefix="₹"
          inputMode="decimal"
          value={price}
          error={price.trim() !== '' && !priceOk ? 'Not a price' : undefined}
          onChange={(e) => setPrice(e.target.value)}
        />
        <Select label="How many" value={count} options={HOW_MANY} onChange={setCount} />
      </div>
      <Button type="submit" look="secondary" disabled={!name.trim() || !priceOk}>
        Add item
      </Button>
    </form>
  );
}

const PRESETS = ['Extra crispy', 'Less oil', 'Less spicy', 'Jain (no onion, garlic)', 'Pack it'];

export function NoteSheet({
  name,
  note,
  onSave,
  onClose,
}: {
  name: string;
  note: string | null;
  onSave: (note: string | null) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(note ?? '');
  const parts = text.split(', ').filter(Boolean);
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Note for ${name}`}
      actions={
        <Button block onClick={() => onSave(text.trim() || null)}>
          Save note
        </Button>
      }
    >
      <div className="flex flex-wrap gap-2">
        {PRESETS.map((p) => {
          const on = parts.includes(p);
          return (
            <button
              key={p}
              type="button"
              aria-pressed={on}
              className={`min-h-touch rounded-md border px-3 ${picked(on)}`}
              onClick={() =>
                setText(
                  (on ? parts.filter((x) => x !== p) : [...parts, p]).join(', ').slice(0, 300),
                )
              }
            >
              {p}
            </button>
          );
        })}
      </div>
      <TextArea
        label="Note for the kitchen"
        value={text}
        maxLength={300}
        onChange={(e) => setText(e.target.value)}
      />
    </Sheet>
  );
}
