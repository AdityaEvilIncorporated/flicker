import { Button, Chip, Empty, ErrorState, Field, Sheet, useToast } from '@flicker/ui';
import { Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import {
  CARD,
  Confirm,
  Header,
  NotSent,
  ROW,
  savedText,
  Stale,
  useCanSave,
  useSave,
} from './common';
import { itemRecord, same } from '../../records';
import { archiveItem, HeldChanges, nameTaken, saveItem } from './item-changes';
import type { ItemInput } from '../../api/input';
import {
  basePaise,
  hrefTo,
  isCombo,
  nameKey,
  outNow,
  priceText,
  readPrice,
  rupees,
  separatePaise,
  type Diet,
  type Item,
  type Part,
} from './model';
import type { PageProps } from './page';
import { CategoryPicker, TaxPicker } from './pickers';

export function Combos({ menu, canChange }: PageProps) {
  const combos = menu.items.filter(isCombo);
  const name = (id: string) => menu.items.find((i) => i.id === id)?.name ?? '';
  return (
    <>
      <Header
        back={hrefTo('')}
        title={`Combos (${combos.length})`}
        action={
          canChange && (
            <a
              href={hrefTo('combo/new')}
              className="inline-flex min-h-touch items-center gap-2 rounded bg-primary px-4 text-label-lg text-on-primary"
            >
              <Plus aria-hidden className="size-5" />
              New combo
            </a>
          )
        }
      />
      {combos.length === 0 && (
        <Empty title="No combos yet">Sell a few items together at one price.</Empty>
      )}
      <ul aria-label="Combos" className="flex flex-col gap-3">
        {combos.map((combo) => {
          const separate = separatePaise(combo.parts, menu.items);
          const saving = separate - basePaise(combo);
          return (
            <li key={combo.id}>
              <a
                href={hrefTo(`combo/${combo.id}`)}
                className="flex flex-col gap-1 rounded-md border border-outline-variant bg-surface-bright p-3"
              >
                <span className="text-label-lg">{combo.name}</span>
                <span className="text-caption text-on-surface-variant">
                  {combo.parts.map((p) => `${p.count} × ${name(p.itemId)}`).join(', ')}
                </span>
                <span className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-title tabular-nums">{rupees(basePaise(combo))}</span>
                  {saving > 0 && (
                    <>
                      <s className="text-on-surface-variant tabular-nums">{rupees(separate)}</s>
                      <span className="text-label">Saves {rupees(saving)}</span>
                    </>
                  )}
                  <span className="ml-auto flex gap-2">
                    {combo.unsent && <NotSent />}
                    {outNow(combo, menu.items) ? (
                      <Chip status="overdue" label="Sold out" />
                    ) : (
                      <Chip status="ready" label="On the menu" />
                    )}
                  </span>
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** A combo is as strict as its strictest part. */
function dietOf(parts: readonly Part[], items: readonly Item[]): Diet {
  const diets = parts.map((p) => items.find((i) => i.id === p.itemId)?.diet);
  return diets.includes('non_veg') ? 'non_veg' : diets.includes('egg') ? 'egg' : 'veg';
}

export function ComboEditor(props: PageProps & { id: string }) {
  const combo = props.menu.items.find((i) => i.id === props.id && isCombo(i));
  const [round, setRound] = useState(0);
  if (props.id !== 'new' && !combo) {
    return (
      <>
        <Header back={hrefTo('combos')} title="Combo" />
        <ErrorState title="Not on the menu">It may have been archived.</ErrorState>
      </>
    );
  }
  return <Editor key={round} {...props} latest={combo} onFresh={() => setRound(round + 1)} />;
}

function Editor({
  menu,
  reload,
  canChange,
  latest,
  onFresh,
}: PageProps & { latest: Item | undefined; onFresh: () => void }) {
  const [combo] = useState(latest);
  const stale =
    combo !== undefined && latest !== undefined && !same(itemRecord(latest), itemRecord(combo));
  const [name, setName] = useState(combo?.name ?? '');
  const [parts, setParts] = useState<Part[]>(combo?.parts ?? []);
  const [price, setPrice] = useState(priceText(combo?.prices?.pricePaise ?? null));
  const [categoryId, setCategoryId] = useState(
    combo?.categoryId ?? (menu.categories.length === 1 ? (menu.categories[0]?.id ?? '') : ''),
  );
  const [taxId, setTaxId] = useState(
    combo?.taxId ?? (menu.taxes.length === 1 ? (menu.taxes[0]?.id ?? '') : ''),
  );
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState('');
  const [asking, setAsking] = useState(false);
  const [newId] = useState(() => crypto.randomUUID());
  const { save, busy } = useSave();
  const toast = useToast();
  const canSave = useCanSave();
  const locked = !canChange;
  const item = (id: string) => menu.items.find((i) => i.id === id);
  const choices = menu.items.filter(
    (i) =>
      !isCombo(i) &&
      i.soldBy === 'piece' &&
      i.id !== combo?.id &&
      nameKey(i.name).includes(nameKey(search)),
  );
  const count = (itemId: string, by: number) =>
    setParts((now) =>
      now.flatMap((p) => {
        if (p.itemId !== itemId) return [p];
        const next = Math.min(99, p.count + by);
        return next > 0 ? [{ itemId, count: next }] : [];
      }),
    );

  async function submit() {
    const paise = readPrice(price);
    const problem =
      name.trim() === ''
        ? 'Add a name.'
        : parts.length === 0
          ? 'Add at least one item.'
          : typeof paise !== 'number'
            ? 'Add the combo price.'
            : categoryId === ''
              ? 'Choose a category.'
              : taxId === ''
                ? 'Choose a tax.'
                : nameTaken(menu, combo?.id ?? newId, { categoryId, name });
    if (problem || typeof paise !== 'number') return toast(problem ?? '', { failed: true });
    const record: ItemInput = {
      categoryId,
      taxId,
      photoId: combo?.photoId ?? null,
      name: name.trim(),
      description: combo?.description ?? null,
      diet: dietOf(parts, menu.items),
      soldBy: 'piece',
      channels: combo?.channels ?? ['dine_in', 'parcel', 'delivery'],
      prices: {
        pricePaise: paise,
        parcelPaise: combo?.prices?.parcelPaise ?? null,
        deliveryPaise: combo?.prices?.deliveryPaise ?? null,
      },
      variants: [],
      groups:
        combo?.groups.map((g) => ({
          id: g.id,
          name: g.name,
          min: g.min,
          max: g.max,
          choices: g.choices.map((c) => ({ id: c.id, name: c.name, pricePaise: c.pricePaise })),
        })) ?? [],
      parts,
    };
    const done = await saveItem(save, latest, newId, record);
    reload();
    if (!done) return;
    toast(savedText('Combo saved', done));
    window.location.hash = hrefTo('combos');
  }

  async function archive() {
    if (!latest) return;
    const done = await archiveItem(save, latest);
    setAsking(false);
    if (!done) return;
    reload();
    toast(savedText('Combo archived', done));
    window.location.hash = hrefTo('combos');
  }

  const step = 'grid size-touch shrink-0 place-items-center';
  return (
    <>
      <Header back={hrefTo('combos')} title={combo ? 'Edit combo' : 'New combo'} />
      {stale && <Stale onShow={onFresh} />}
      {latest?.held && <HeldChanges item={latest} menu={menu} />}
      <Field
        label="Name"
        value={name}
        maxLength={120}
        disabled={locked}
        onChange={(e) => setName(e.target.value)}
      />
      <div className={CARD}>
        {parts.map((p) => (
          <div key={p.itemId} className="flex items-center gap-1 px-3">
            <span className="grow py-2">
              {p.count} × {item(p.itemId)?.name}
            </span>
            <span className="tabular-nums">
              {item(p.itemId) && rupees(basePaise(item(p.itemId) as Item) * p.count)}
            </span>
            {!locked && (
              <>
                <button
                  type="button"
                  className={step}
                  aria-label={`One less ${item(p.itemId)?.name}`}
                  onClick={() => count(p.itemId, -1)}
                >
                  <Minus aria-hidden className="size-4" />
                </button>
                <button
                  type="button"
                  className={step}
                  aria-label={`One more ${item(p.itemId)?.name}`}
                  onClick={() => count(p.itemId, 1)}
                >
                  <Plus aria-hidden className="size-4" />
                </button>
              </>
            )}
          </div>
        ))}
        {!locked && (
          <Button
            look="quiet"
            block
            icon={<Plus aria-hidden className="size-5" />}
            onClick={() => setPicking(true)}
          >
            Add item
          </Button>
        )}
      </div>
      {parts.length > 0 && (
        <p className="text-on-surface-variant">
          Bought separately {rupees(separatePaise(parts, menu.items))}
        </p>
      )}
      <Field
        label="Combo price"
        prefix="₹"
        inputMode="decimal"
        disabled={locked}
        value={price}
        onChange={(e) => setPrice(e.target.value)}
        error={readPrice(price) === undefined ? 'Type a number like 150.' : undefined}
      />
      <CategoryPicker
        categories={menu.categories}
        value={categoryId}
        disabled={locked}
        reload={reload}
        onChange={setCategoryId}
      />
      <TaxPicker
        taxes={menu.taxes}
        value={taxId}
        disabled={locked}
        reload={reload}
        onChange={setTaxId}
      />
      {!locked && (
        <>
          <Button block busy={busy} disabled={stale || !canSave} onClick={() => void submit()}>
            Save combo
          </Button>
          {combo && (
            <Button block look="quiet" disabled={stale || !canSave} onClick={() => setAsking(true)}>
              Archive combo
            </Button>
          )}
        </>
      )}
      <Sheet open={picking} onClose={() => setPicking(false)} title="Add an item">
        <Field
          label="Search items"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {choices.length === 0 && <p>No items to add.</p>}
        <ul aria-label="Items to add" className={CARD}>
          {choices.slice(0, 30).map((i) => (
            <li key={i.id}>
              <button
                type="button"
                className={ROW}
                onClick={() => {
                  if (parts.some((p) => p.itemId === i.id)) count(i.id, 1);
                  else setParts([...parts, { itemId: i.id, count: 1 }]);
                  setPicking(false);
                  setSearch('');
                }}
              >
                <span className="grow">{i.name}</span>
                <span className="tabular-nums">{rupees(basePaise(i))}</span>
              </button>
            </li>
          ))}
        </ul>
      </Sheet>
      <Confirm
        open={asking}
        title="Archive this combo?"
        action="Archive combo"
        busy={busy}
        onClose={() => setAsking(false)}
        onYes={() => void archive()}
      >
        It leaves the menu. Its items stay.
      </Confirm>
    </>
  );
}
