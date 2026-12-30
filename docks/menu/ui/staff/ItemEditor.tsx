import { DockSlot, fileAddress } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Field, Select, Sheet, TextArea, Toggle, useToast } from '@flicker/ui';
import { Camera } from 'lucide-react';
import { useRef, useState } from 'react';
import { shrinkPhoto } from '../../client/shrink-photo';
import type { ItemInput } from '../../api/input';
import { itemRecord, same } from '../../records';
import {
  CARD,
  Confirm,
  Header,
  NeedsInternet,
  OpenRow,
  ROW,
  savedText,
  Stale,
  useCanSave,
  useOnline,
  useSave,
} from './common';
import { archiveItem, HeldChanges, nameTaken, saveItem, usedInCombo } from './item-changes';
import {
  hrefTo,
  MENU_PATH,
  nameKey,
  priceText,
  readPrice,
  rupees,
  type Channel,
  type Diet,
  type Item,
  type PriceSet,
} from './model';
import type { PageProps } from './page';
import { CategoryPicker, TaxPicker } from './pickers';

interface PriceDraft {
  price: string;
  parcel: string;
  delivery: string;
}
interface Size extends PriceDraft {
  id: string;
  name: string;
}
interface Extra {
  id: string;
  name: string;
  price: string;
}
interface Group {
  /** "Any number of these": grows as add-ons are added. Never one whose limit the person chose. */
  open: boolean;
  id: string;
  name: string;
  min: number;
  max: number;
  choices: Extra[];
}
interface Draft {
  name: string;
  categoryId: string;
  taxId: string;
  photoId: string | null;
  description: string;
  diet: Diet | null;
  soldBy: 'piece' | 'weight';
  channels: Channel[];
  prices: PriceDraft;
  variants: Size[];
  groups: Group[];
}

const EXTRAS = 'Add-ons';
const priceDraft = (p: PriceSet | null | undefined): PriceDraft => ({
  price: priceText(p?.pricePaise ?? null),
  parcel: priceText(p?.parcelPaise ?? null),
  delivery: priceText(p?.deliveryPaise ?? null),
});

function draftOf(item: Item | undefined, categoryId: string, taxId: string): Draft {
  return {
    name: item?.name ?? '',
    categoryId: item?.categoryId ?? categoryId,
    taxId: item?.taxId ?? taxId,
    photoId: item?.photoId ?? null,
    description: item?.description ?? '',
    diet: item?.diet ?? null,
    soldBy: item?.soldBy ?? 'piece',
    channels: item?.channels ?? ['dine_in', 'parcel', 'delivery'],
    prices: priceDraft(item?.prices),
    variants: (item?.variants ?? []).map((v) => ({ id: v.id, name: v.name, ...priceDraft(v) })),
    groups: (item?.groups ?? []).map((g) => ({
      open: g.name === EXTRAS && g.min === 0 && g.max >= g.choices.length,
      id: g.id,
      name: g.name,
      min: g.min,
      max: g.max,
      choices: g.choices.map((c) => ({ id: c.id, name: c.name, price: priceText(c.pricePaise) })),
    })),
  };
}

/** The prices to send, or undefined when a box does not hold one. */
function priceSetOf(draft: PriceDraft): PriceSet | undefined {
  const price = readPrice(draft.price);
  const parcel = readPrice(draft.parcel);
  const delivery = readPrice(draft.delivery);
  if (price === null || price === undefined || parcel === undefined || delivery === undefined)
    return undefined;
  return { pricePaise: price, parcelPaise: parcel, deliveryPaise: delivery };
}

/** What still stops the item from being saved, in the person's words. */
function missing(draft: Draft): string | undefined {
  if (draft.name.trim() === '') return 'Add a name.';
  if (draft.categoryId === '') return 'Choose a category.';
  if (draft.diet === null) return 'Choose veg, egg or non-veg.';
  if (draft.taxId === '') return 'Choose a tax.';
  if (draft.variants.length === 0 && !priceSetOf(draft.prices)) return 'Add a price.';
  if (
    draft.soldBy === 'weight' &&
    draft.groups.some((g) => g.choices.some((c) => (readPrice(c.price) ?? 0) > 0))
  )
    return 'Add-ons of an item sold by weight cannot cost extra.';
  if (repeated(draft.variants)) return 'Two sizes have the same name.';
  for (const g of draft.groups) {
    if (g.choices.length === 0) return `Add a choice to “${g.name}”, or remove it.`;
    if (repeated(g.choices)) return `Two choices in “${g.name}” have the same name.`;
    if (g.min > g.choices.length)
      return `“${g.name}” asks for at least ${g.min}, but has ${g.choices.length}.`;
  }
  return undefined;
}

const repeated = (list: readonly { name: string }[]) =>
  new Set(list.map((x) => nameKey(x.name))).size < list.length;

/** Call it once nothing is missing. */
function recordOf(draft: Draft): ItemInput {
  return {
    categoryId: draft.categoryId,
    taxId: draft.taxId,
    photoId: draft.photoId,
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    diet: draft.diet ?? 'veg',
    soldBy: draft.soldBy,
    channels: draft.channels,
    prices: draft.variants.length > 0 ? null : (priceSetOf(draft.prices) ?? null),
    variants: draft.variants.flatMap((v) => {
      const prices = priceSetOf(v);
      return prices ? [{ id: v.id, name: v.name.trim(), ...prices }] : [];
    }),
    groups: draft.groups.map((g) => ({
      id: g.id,
      name: g.name,
      min: Math.min(g.min, g.max),
      max: g.max,
      choices: g.choices.map((c) => ({
        id: c.id,
        name: c.name.trim(),
        pricePaise: readPrice(c.price) ?? 0,
      })),
    })),
    parts: [],
  };
}

const DIETS: { value: Diet; label: string }[] = [
  { value: 'veg', label: 'Veg' },
  { value: 'egg', label: 'Egg' },
  { value: 'non_veg', label: 'Non-veg' },
];

export function ItemEditor(props: PageProps & { id: string; part: string }) {
  const { menu, id } = props;
  const item = menu.items.find((i) => i.id === id);
  const [round, setRound] = useState(0);
  if (id !== 'new' && !item) {
    return (
      <>
        <Header back={hrefTo('')} title="Item details" />
        <ErrorState title="Not on the menu">It may have been archived.</ErrorState>
      </>
    );
  }
  return <Editor key={round} {...props} latest={item} onFresh={() => setRound(round + 1)} />;
}

function Editor({
  menu,
  reload,
  canChange,
  latest,
  onFresh,
  part,
}: PageProps & { latest: Item | undefined; onFresh: () => void; part: string }) {
  // What the boxes were filled from. Its version is the one a save may replace.
  const [item] = useState(latest);
  const stale =
    item !== undefined && latest !== undefined && !same(itemRecord(latest), itemRecord(item));
  const one = <T extends { id: string }>(list: T[]) =>
    list.length === 1 ? (list[0]?.id ?? '') : '';
  const [draft, setDraft] = useState(() => draftOf(item, one(menu.categories), one(menu.taxes)));
  const [newId] = useState(() => item?.id ?? crypto.randomUUID());
  const [asking, setAsking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const { save, busy } = useSave();
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const self = hrefTo(`item/${item?.id ?? 'new'}`);
  const online = useOnline();
  const canSave = useCanSave();
  const locked = !canChange;

  async function submit() {
    const problem = missing(draft) ?? nameTaken(menu, item?.id ?? newId, draft);
    if (problem) return toast(problem, { failed: true });
    const done = await saveItem(save, latest, newId, recordOf(draft));
    reload();
    if (!done) return;
    toast(savedText('Item saved', done));
    window.location.hash = hrefTo('');
  }

  async function archive() {
    if (!latest) return;
    const problem = usedInCombo(menu, latest.id);
    if (problem) {
      setAsking(false);
      return toast(problem, { failed: true });
    }
    const done = await archiveItem(save, latest);
    setAsking(false);
    if (!done) return;
    reload();
    toast(savedText('Item archived', done));
    window.location.hash = hrefTo('');
  }

  async function addPhoto(picked: File | undefined) {
    if (!picked) return;
    setUploading(true);
    try {
      const small = await shrinkPhoto(picked);
      const done = await save<{ id: string }>(
        '/photos',
        { method: 'POST', body: small },
        { content: `${picked.name} ${picked.size} ${picked.lastModified}` },
      );
      if (done?.answer) set({ photoId: done.answer.id });
    } catch {
      toast('That picture could not be opened. Try another.', { failed: true });
    } finally {
      setUploading(false);
    }
  }

  if (part === 'prices') return <Prices draft={draft} set={set} back={self} locked={locked} />;
  if (part === 'sizes') return <Sizes draft={draft} set={set} back={self} locked={locked} />;

  const extras = draft.variants.length + draft.groups.reduce((n, g) => n + g.choices.length, 0);
  return (
    <>
      <Header back={hrefTo('')} title={item ? 'Item details' : 'New item'} />
      {stale && <Stale onShow={onFresh} />}
      {latest?.held && <HeldChanges item={latest} menu={menu} />}
      <div className="flex items-center gap-3 rounded-md border border-outline-variant bg-surface-bright p-3">
        <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded border border-outline-variant">
          {draft.photoId ? (
            <img
              src={fileAddress(`${MENU_PATH}/photos/${draft.photoId}`)}
              alt=""
              className="size-full object-cover"
            />
          ) : (
            <Camera aria-hidden className="size-5 text-on-surface-variant" />
          )}
        </span>
        <span className="grow text-on-surface-variant">Photo</span>
        {!locked && (
          <>
            {draft.photoId && (
              <Button look="quiet" onClick={() => set({ photoId: null })}>
                Remove
              </Button>
            )}
            <Button
              look="quiet"
              busy={uploading}
              disabled={!online}
              onClick={() => file.current?.click()}
            >
              {draft.photoId ? 'Change' : 'Add'}
            </Button>
            <input
              ref={file}
              type="file"
              accept="image/*"
              hidden
              aria-label="Photo file"
              onChange={(e) => {
                void addPhoto(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </>
        )}
      </div>
      {!locked && <NeedsInternet>A new photo or tax needs the internet.</NeedsInternet>}
      <Field
        label="Name"
        value={draft.name}
        maxLength={120}
        disabled={locked}
        onChange={(e) => set({ name: e.target.value })}
      />
      <CategoryPicker
        categories={menu.categories}
        value={draft.categoryId}
        disabled={locked}
        reload={reload}
        onChange={(categoryId) => set({ categoryId })}
      />
      <TextArea
        label="Description"
        value={draft.description}
        maxLength={500}
        disabled={locked}
        onChange={(e) => set({ description: e.target.value })}
      />
      <div role="group" aria-label="Veg or non-veg" className="grid grid-cols-3 gap-2">
        {DIETS.map((d) => (
          <Button
            key={d.value}
            look={draft.diet === d.value ? 'primary' : 'secondary'}
            aria-pressed={draft.diet === d.value}
            disabled={locked}
            onClick={() => set({ diet: d.value })}
          >
            {d.label}
          </Button>
        ))}
      </div>
      <TaxPicker
        taxes={menu.taxes}
        value={draft.taxId}
        disabled={locked}
        reload={reload}
        onChange={(taxId) => set({ taxId })}
      />
      <div className={CARD}>
        {draft.variants.length === 0 && (
          <OpenRow
            label="Prices"
            value={
              priceSetOf(draft.prices)
                ? rupees(priceSetOf(draft.prices)?.pricePaise ?? 0)
                : 'Not set'
            }
            href={`${self}/prices`}
          />
        )}
        <OpenRow label="Sizes and add-ons" value={extras || 'None'} href={`${self}/sizes`} />
      </div>
      {/* Another feature, such as Kitchen, may add its own line here while it is on. */}
      {item && latest?.onlyHere !== true && (
        <DockSlot name="menu.item" context={{ itemId: item.id }} />
      )}
      {!locked && (
        <>
          <Button
            block
            busy={busy || uploading}
            disabled={stale || !canSave}
            onClick={() => void submit()}
          >
            Save item
          </Button>
          {item && (
            <Button block look="quiet" disabled={stale || !canSave} onClick={() => setAsking(true)}>
              Archive item
            </Button>
          )}
        </>
      )}
      <Confirm
        open={asking}
        title="Archive this item?"
        action="Archive item"
        busy={busy}
        onClose={() => setAsking(false)}
        onYes={() => void archive()}
      >
        It leaves the menu. Old bills keep it, and you can bring it back later.
      </Confirm>
    </>
  );
}

interface PartProps {
  draft: Draft;
  set: (patch: Partial<Draft>) => void;
  back: string;
  locked: boolean;
}

function PriceBoxes({
  value,
  onChange,
  locked,
}: {
  value: PriceDraft;
  onChange: (value: PriceDraft) => void;
  locked: boolean;
}) {
  const box = (key: keyof PriceDraft, label: string, hint?: string) => (
    <Field
      label={label}
      {...(hint ? { placeholder: hint } : {})}
      prefix="₹"
      inputMode="decimal"
      disabled={locked}
      value={value[key]}
      error={readPrice(value[key]) === undefined ? 'Type a number like 140 or 140.50.' : undefined}
      onChange={(e) => onChange({ ...value, [key]: e.target.value })}
    />
  );
  return (
    <>
      {box('price', 'Dine-in')}
      {box('parcel', 'Parcel', 'Same as dine-in')}
      {box('delivery', 'Delivery', 'Same as dine-in')}
    </>
  );
}

function Done({ back }: { back: string }) {
  return (
    <a
      href={back}
      className="inline-flex min-h-touch items-center justify-center rounded bg-primary text-label-lg text-on-primary"
    >
      Done
    </a>
  );
}

function Prices({ draft, set, back, locked }: PartProps) {
  return (
    <>
      <Header back={back} title={draft.name || 'Prices'} />
      <PriceBoxes value={draft.prices} locked={locked} onChange={(prices) => set({ prices })} />
      <Toggle
        label="Sell by weight"
        hint="The price is for one kilogram"
        disabled={locked}
        checked={draft.soldBy === 'weight'}
        onChange={(on) => set({ soldBy: on ? 'weight' : 'piece' })}
      />
      <Done back={back} />
    </>
  );
}

type Editing =
  | { kind: 'size'; size: Size; isNew: boolean }
  | { kind: 'extra'; groupId: string; extra: Extra; isNew: boolean }
  | { kind: 'group'; group: Group; isNew: boolean };

function Sizes({ draft, set, back, locked }: PartProps) {
  const [editing, setEditing] = useState<Editing>();
  const addExtra = (groupId?: string) => {
    const group = draft.groups.find((g) => (groupId ? g.id === groupId : g.name === EXTRAS));
    setEditing({
      kind: 'extra',
      groupId: group?.id ?? '',
      extra: { id: crypto.randomUUID(), name: '', price: '' },
      isNew: true,
    });
  };

  function keep(edited: Editing) {
    if (edited.kind === 'size') {
      set({
        variants: edited.isNew
          ? [...draft.variants, edited.size]
          : draft.variants.map((v) => (v.id === edited.size.id ? edited.size : v)),
      });
    } else if (edited.kind === 'group') {
      set({
        groups: edited.isNew
          ? [...draft.groups, edited.group]
          : draft.groups.map((g) => (g.id === edited.group.id ? edited.group : g)),
      });
    } else if (edited.groupId === '') {
      set({
        groups: [
          ...draft.groups,
          {
            id: crypto.randomUUID(),
            name: EXTRAS,
            min: 0,
            max: 1,
            open: true,
            choices: [edited.extra],
          },
        ],
      });
    } else {
      set({
        groups: draft.groups.map((g) => {
          if (g.id !== edited.groupId) return g;
          if (!edited.isNew)
            return {
              ...g,
              choices: g.choices.map((c) => (c.id === edited.extra.id ? edited.extra : c)),
            };
          const max = g.open ? Math.min(50, g.choices.length + 1) : g.max;
          return { ...g, max, choices: [...g.choices, edited.extra] };
        }),
      });
    }
    setEditing(undefined);
  }

  function remove(edited: Editing) {
    if (edited.kind === 'size') {
      const variants = draft.variants.filter((v) => v.id !== edited.size.id);
      // The last size's price becomes the item's own.
      set({ variants, ...(variants.length === 0 ? { prices: edited.size } : {}) });
    } else if (edited.kind === 'group') {
      set({ groups: draft.groups.filter((g) => g.id !== edited.group.id) });
    } else {
      set({
        groups: draft.groups
          .map((g) => ({ ...g, choices: g.choices.filter((c) => c.id !== edited.extra.id) }))
          .filter((g) => g.choices.length > 0),
      });
    }
    setEditing(undefined);
  }

  return (
    <>
      <Header back={back} title="Sizes and add-ons" />
      <section aria-label="Sizes" className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h3 className="text-title">Sizes (pick 1)</h3>
          {!locked && (
            <Button
              look="quiet"
              onClick={() =>
                setEditing({
                  kind: 'size',
                  isNew: true,
                  // The first size starts with the price the item had.
                  size: {
                    id: crypto.randomUUID(),
                    name: '',
                    ...(draft.variants.length === 0 ? draft.prices : priceDraft(null)),
                  },
                })
              }
            >
              + Add size
            </Button>
          )}
        </div>
        {draft.variants.length === 0 ? (
          <p className="text-on-surface-variant">One size only.</p>
        ) : (
          <ul className={CARD}>
            {draft.variants.map((size) => (
              <li key={size.id}>
                <button
                  type="button"
                  disabled={locked}
                  className={ROW}
                  onClick={() => setEditing({ kind: 'size', size, isNew: false })}
                >
                  <span className="grow">{size.name}</span>
                  <span className="tabular-nums">₹{size.price}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {(draft.groups.length > 0 ? draft.groups : [undefined]).map((group) => (
        <section
          key={group?.id ?? 'none'}
          aria-label={group?.name ?? EXTRAS}
          className="flex flex-col gap-2"
        >
          <div className="flex items-center justify-between gap-2">
            {group && !locked ? (
              <button
                type="button"
                className="min-h-touch text-left text-title underline-offset-4 hover:underline"
                onClick={() => setEditing({ kind: 'group', group, isNew: false })}
              >
                {group.name} (
                {group.min > 0
                  ? `pick ${group.min === group.max ? group.min : `${group.min} to ${group.max}`}`
                  : 'optional'}
                )
              </button>
            ) : (
              <h3 className="text-title">{group?.name ?? 'Add-ons (optional)'}</h3>
            )}
            {!locked && (
              <Button look="quiet" onClick={() => addExtra(group?.id)}>
                + Add-on
              </Button>
            )}
          </div>
          {group && (
            <ul className={CARD}>
              {group.choices.map((extra) => (
                <li key={extra.id}>
                  <button
                    type="button"
                    disabled={locked}
                    className={ROW}
                    onClick={() =>
                      setEditing({ kind: 'extra', groupId: group.id, extra, isNew: false })
                    }
                  >
                    <span className="grow">{extra.name}</span>
                    <span className="tabular-nums">+₹{extra.price || 0}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
      {!locked && draft.groups.length > 0 && (
        <Button
          look="secondary"
          onClick={() =>
            setEditing({
              kind: 'group',
              isNew: true,
              group: {
                id: crypto.randomUUID(),
                name: '',
                min: 1,
                max: 1,
                open: false,
                choices: [],
              },
            })
          }
        >
          Add another choice group
        </Button>
      )}
      <Done back={back} />
      {editing && (
        <PartSheet
          editing={editing}
          onKeep={keep}
          onRemove={remove}
          onClose={() => setEditing(undefined)}
        />
      )}
    </>
  );
}

const COUNTS = Array.from({ length: 51 }, (_, n) => ({ value: String(n), label: String(n) }));

function PartSheet({
  editing,
  onKeep,
  onRemove,
  onClose,
}: {
  editing: Editing;
  onKeep: (edited: Editing) => void;
  onRemove: (edited: Editing) => void;
  onClose: () => void;
}) {
  const [now, setNow] = useState(editing);
  const name =
    now.kind === 'size' ? now.size.name : now.kind === 'extra' ? now.extra.name : now.group.name;
  const ready =
    name.trim() !== '' &&
    (now.kind !== 'size' || priceSetOf(now.size) !== undefined) &&
    (now.kind !== 'extra' || readPrice(now.extra.price) !== undefined);
  const what = now.kind === 'size' ? 'size' : now.kind === 'extra' ? 'add-on' : 'choice group';
  return (
    <Sheet
      open
      onClose={onClose}
      title={`${now.isNew ? 'New' : 'Edit'} ${what}`}
      actions={
        <>
          {!now.isNew && (
            <Button look="quiet" onClick={() => onRemove(now)}>
              Remove
            </Button>
          )}
          <Button disabled={!ready} onClick={() => onKeep(now)}>
            {now.isNew ? `Add ${what}` : 'Keep'}
          </Button>
        </>
      }
    >
      <Field
        label="Name"
        value={name}
        maxLength={120}
        onChange={(e) => {
          const to = e.target.value;
          if (now.kind === 'size') setNow({ ...now, size: { ...now.size, name: to } });
          else if (now.kind === 'extra') setNow({ ...now, extra: { ...now.extra, name: to } });
          else setNow({ ...now, group: { ...now.group, name: to } });
        }}
      />
      {now.kind === 'size' && (
        <PriceBoxes
          value={now.size}
          locked={false}
          onChange={(prices) => setNow({ ...now, size: { ...now.size, ...prices } })}
        />
      )}
      {now.kind === 'extra' && (
        <Field
          label="Extra price"
          prefix="₹"
          inputMode="decimal"
          placeholder="0"
          value={now.extra.price}
          error={readPrice(now.extra.price) === undefined ? 'Type a number like 20.' : undefined}
          onChange={(e) => setNow({ ...now, extra: { ...now.extra, price: e.target.value } })}
        />
      )}
      {now.kind === 'group' && (
        <div className="grid grid-cols-2 gap-2">
          <Select
            label="Must pick at least"
            value={String(now.group.min)}
            options={COUNTS}
            onChange={(v) =>
              setNow({
                ...now,
                group: {
                  ...now.group,
                  open: false,
                  min: Number(v),
                  max: Math.max(Number(v), now.group.max),
                },
              })
            }
          />
          <Select
            label="Can pick at most"
            value={String(now.group.max)}
            options={COUNTS.slice(1)}
            onChange={(v) =>
              setNow({
                ...now,
                group: {
                  ...now.group,
                  open: false,
                  max: Number(v),
                  min: Math.min(Number(v), now.group.min),
                },
              })
            }
          />
        </div>
      )}
    </Sheet>
  );
}
