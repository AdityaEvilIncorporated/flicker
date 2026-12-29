import { priceForWeight } from '@flicker/money';
import { Button, cx, Sheet } from '@flicker/ui';
import { useState } from 'react';
import type { PublicItem } from '../../client/public-menu';
import { DietMark, DIETS, Stepper } from './common';
import { menuAddress } from './load';
import { amountText, GRAM_STEP, MAX_GRAMS, MAX_PIECES, money, priceFor, type Line } from './order';
import { priceText, takeawayOnly } from './prices';

const OPTION = 'flex min-h-touch items-center gap-3 py-1';

function Photo({ src }: { src: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <img
      src={src}
      alt=""
      onError={() => setBroken(true)}
      className="aspect-[4/3] w-full rounded-md bg-surface-high object-cover"
    />
  );
}

/** What an item is, and, when ordering is on, how to add it. */
export function ItemSheet({
  code,
  item,
  ordering,
  atTable,
  full,
  onAdd,
  onClose,
}: {
  code: string;
  item: PublicItem;
  /** WhatsApp ordering is on and this item can be in the order. */
  ordering: boolean;
  /** The order is eaten here, so it has eat-here prices. */
  atTable: boolean;
  /** The order has as many lines as a message can carry. */
  full: boolean;
  onAdd: (line: Line) => void;
  onClose: () => void;
}) {
  const [variantId, setVariant] = useState(
    () => item.variants.find((v) => priceFor(v, atTable) !== null && !v.soldOut)?.id ?? null,
  );
  const [picked, setPicked] = useState<Readonly<Record<string, number>>>({});
  const weighed = item.unit === 'weight';
  const step = weighed ? GRAM_STEP : 1;
  const [quantity, setQuantity] = useState(step);

  const variant = item.variants.find((v) => v.id === variantId);
  const unit = priceFor(variant ?? item, atTable);
  const countOf = (group: PublicItem['groups'][number]) =>
    group.choices.reduce((sum, c) => sum + (picked[c.id] ?? 0), 0);
  const missing = item.groups.find((g) => countOf(g) < g.min);
  const extras = item.groups
    .flatMap((g) => g.choices)
    .reduce((sum, c) => sum + c.price * (picked[c.id] ?? 0), 0);
  const total =
    unit === null ? 0 : weighed ? priceForWeight(unit, quantity) : (unit + extras) * quantity;

  // What the menu says for eating here. Takeaway is named wherever it costs something else.
  const here = variant ? variant.price : item.price;
  const away = ordering && !atTable && unit !== null && unit !== here;
  // Picked, and sold out or gone since the sheet was opened.
  const sizeGone = item.variants.length > 0 && (!variant || variant.soldOut || unit === null);
  const choiceGone = item.groups.flatMap((g) => g.choices).find((c) => c.soldOut && picked[c.id]);

  const set = (id: string, times: number) => setPicked((was) => ({ ...was, [id]: times }));
  const add = () => {
    // Only choices the item still has: the menu may have been loaded again meanwhile.
    const choices = item.groups
      .flatMap((g) => g.choices)
      .flatMap((c) => ((picked[c.id] ?? 0) > 0 ? [[c.id, picked[c.id] ?? 0] as const] : []));
    onAdd({
      key: [item.id, variantId ?? '', ...choices.map(([id, n]) => `${id}:${n}`).sort()].join(' '),
      itemId: item.id,
      variantId,
      choices,
      quantity,
    });
  };

  return (
    <Sheet open onClose={onClose} title={item.name}>
      {item.photo && <Photo src={`${menuAddress(code)}/photos/${item.photo}`} />}
      <p className="flex items-center gap-2 text-label">
        <DietMark diet={item.diet} silent />
        {DIETS[item.diet].word}
        <span className="ml-auto text-label-lg">{priceText(item)}</span>
      </p>
      {item.variants.length === 0 && away && here !== null && (
        <p className="text-right text-label">Takeaway {money(unit)}</p>
      )}
      {item.soldOut && <p className="text-label">Sold out</p>}
      {atTable && takeawayOnly(item) && (
        <p className="text-label">Takeaway only. It cannot be ordered from a table.</p>
      )}
      {item.description && <p className="break-words">{item.description}</p>}
      {item.parts.length > 0 && (
        <p className="break-words text-on-surface-variant">{item.parts.join(', ')}</p>
      )}

      {item.variants.length > 0 && (
        <fieldset>
          <legend className="text-title">Size</legend>
          {item.variants.map((v) => {
            const shown = v.price ?? v.parcel;
            const takeaway =
              ordering && !atTable && v.parcel !== null && v.parcel !== shown ? v.parcel : null;
            const notSold = ordering && priceFor(v, atTable) === null;
            const out = v.soldOut || notSold;
            return (
              <label key={v.id} className={cx(OPTION, out && 'text-on-surface-variant')}>
                {ordering && (
                  <input
                    type="radio"
                    name="size"
                    className="size-5 accent-primary"
                    checked={variantId === v.id}
                    disabled={out}
                    onChange={() => setVariant(v.id)}
                  />
                )}
                <span className="min-w-0 grow break-words">
                  {v.name}
                  {v.soldOut && ' (sold out)'}
                  {notSold && !v.soldOut && (atTable ? ' (takeaway only)' : ' (not for takeaway)')}
                </span>
                {shown !== null && (
                  <span className="text-right">
                    {money(shown)}
                    {takeaway !== null && (
                      <span className="block text-caption">Takeaway {money(takeaway)}</span>
                    )}
                  </span>
                )}
              </label>
            );
          })}
        </fieldset>
      )}

      {item.groups.map((group) => {
        const count = countOf(group);
        const one = group.max === 1;
        return (
          <fieldset key={group.id}>
            <legend className="text-title">{group.name}</legend>
            <p className="text-caption text-on-surface-variant">
              {group.min === 0
                ? `Optional, up to ${group.max}`
                : group.min === group.max
                  ? `Choose ${group.min}`
                  : `Choose ${group.min} to ${group.max}`}
            </p>
            {group.choices.map((choice) => {
              const times = picked[choice.id] ?? 0;
              const text = (
                <>
                  <span className="min-w-0 grow break-words">
                    {choice.name}
                    {choice.soldOut && ' (sold out)'}
                  </span>
                  {choice.price > 0 && <span>+ {money(choice.price)}</span>}
                </>
              );
              if (!ordering) {
                return (
                  <p key={choice.id} className={OPTION}>
                    {text}
                  </p>
                );
              }
              // One of several is a tick. Where more may be chosen, the same one can be taken twice.
              return one ? (
                <label key={choice.id} className={OPTION}>
                  <input
                    type={group.min === 1 ? 'radio' : 'checkbox'}
                    name={group.id}
                    className="size-5 accent-primary"
                    checked={times > 0}
                    // A tick made before it ran out can still be taken off.
                    disabled={choice.soldOut && times === 0}
                    onChange={(e) =>
                      setPicked((was) => ({
                        ...was,
                        ...Object.fromEntries(group.choices.map((c) => [c.id, 0])),
                        [choice.id]: e.target.checked ? 1 : 0,
                      }))
                    }
                  />
                  {text}
                </label>
              ) : (
                <div key={choice.id} className={OPTION}>
                  {text}
                  <Stepper
                    label={choice.name}
                    text={String(times)}
                    less={times > 0 ? () => set(choice.id, times - 1) : undefined}
                    more={
                      !choice.soldOut && count < group.max
                        ? () => set(choice.id, times + 1)
                        : undefined
                    }
                  />
                </div>
              );
            })}
          </fieldset>
        );
      })}

      {ordering && (
        <div className="sticky bottom-0 flex flex-col gap-2 border-t border-outline-variant bg-surface-bright pt-3">
          <div className="flex items-center justify-between gap-3">
            <span>{weighed ? 'Weight' : 'How many'}</span>
            <Stepper
              label={weighed ? 'weight' : 'quantity'}
              text={weighed ? amountText(item, quantity) : String(quantity)}
              less={quantity > step ? () => setQuantity(quantity - step) : undefined}
              more={
                quantity < (weighed ? MAX_GRAMS : MAX_PIECES)
                  ? () => setQuantity(quantity + step)
                  : undefined
              }
            />
          </div>
          <Button
            block
            disabled={
              full || unit === null || sizeGone || choiceGone !== undefined || missing !== undefined
            }
            onClick={add}
          >
            {full
              ? 'Your order is full'
              : sizeGone
                ? 'Choose a size'
                : choiceGone
                  ? `${choiceGone.name} is sold out`
                  : missing
                    ? `Choose ${missing.name}`
                    : `Add to order · ${money(total)}${away ? ' takeaway' : ''}`}
          </Button>
        </div>
      )}
    </Sheet>
  );
}
