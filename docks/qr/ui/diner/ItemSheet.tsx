import type { ChosenItem, MenuItem } from '@flicker/schemas';
import { Button, cx, DietMark, DIETS, Field, Sheet, Stepper } from '@flicker/ui';
import { useState } from 'react';
import {
  GRAM_STEP,
  grams,
  MAX_GRAMS,
  MAX_PIECES,
  money,
  priceText,
  sheetTotal,
  taxWord,
} from './data';

const OPTION = 'flex min-h-touch items-center gap-3 py-1';

export function ItemSheet({
  item,
  canAdd,
  add,
  addWord = 'Add to the cart',
  onClose,
}: {
  item: MenuItem;
  canAdd: boolean;
  /** Returns what went wrong, or nothing. */
  add: (item: ChosenItem) => Promise<string | undefined>;
  addWord?: string;
  onClose: () => void;
}) {
  // One id for as long as the sheet is open, so a second tap after a lost answer adds nothing twice.
  const [lineId] = useState(() => crypto.randomUUID());
  const [variantId, setVariant] = useState(
    () => item.variants.find((v) => !v.soldOut)?.variantId ?? null,
  );
  const [picked, setPicked] = useState<Readonly<Record<string, number>>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const weighed = item.soldBy === 'weight';
  const step = weighed ? GRAM_STEP : 1;
  const [quantity, setQuantity] = useState(step);

  const unit = item.variants.find((v) => v.variantId === variantId)?.unitPaise ?? item.unitPaise;
  const countOf = (group: MenuItem['groups'][number]) =>
    group.choices.reduce((sum, c) => sum + (picked[c.choiceId] ?? 0), 0);
  const missing = item.groups.find((g) => countOf(g) < g.min);
  const extras = item.groups
    .flatMap((g) => g.choices)
    .reduce((sum, c) => sum + c.unitPaise * (picked[c.choiceId] ?? 0), 0);
  const total = unit === null ? 0 : sheetTotal(item, unit, extras, quantity);
  const set = (id: string, times: number) => setPicked((was) => ({ ...was, [id]: times }));

  const send = async () => {
    setBusy(true);
    setProblem(undefined);
    const failed = await add({
      lineId,
      itemId: item.itemId,
      variantId,
      choices: item.groups
        .flatMap((g) => g.choices)
        .flatMap((c) =>
          (picked[c.choiceId] ?? 0) > 0
            ? [{ choiceId: c.choiceId, count: picked[c.choiceId] ?? 0 }]
            : [],
        ),
      amount: weighed ? { unit: 'gram', grams: quantity } : { unit: 'piece', count: quantity },
      note: note.trim() || null,
    });
    setBusy(false);
    if (failed === undefined) onClose();
    else setProblem(failed);
  };

  return (
    <Sheet open onClose={onClose} title={item.name}>
      <p className="flex items-center gap-2 text-label">
        <DietMark diet={item.diet} silent />
        {DIETS[item.diet].word}
        <span className="ml-auto text-right">
          <span className="block text-label-lg">{priceText(item)}</span>
          <span className="block text-caption text-on-surface-variant">
            {taxWord([item.taxClass])}
          </span>
        </span>
      </p>
      {item.description && <p className="break-words">{item.description}</p>}
      {item.parts.length > 0 && (
        <p className="break-words text-on-surface-variant">
          {item.parts.map((p) => `${p.count} × ${p.name}`).join(', ')}
        </p>
      )}

      {item.variants.length > 0 && (
        <fieldset>
          <legend className="text-title">Size</legend>
          {item.variants.map((v) => (
            <label key={v.variantId} className={cx(OPTION, v.soldOut && 'text-on-surface-variant')}>
              <input
                type="radio"
                name="size"
                className="size-5 accent-primary"
                checked={variantId === v.variantId}
                disabled={v.soldOut || !canAdd}
                onChange={() => setVariant(v.variantId)}
              />
              <span className="min-w-0 grow break-words">
                {v.name}
                {v.soldOut && ' (sold out)'}
              </span>
              <span className="shrink-0 whitespace-nowrap">{money(v.unitPaise)}</span>
            </label>
          ))}
        </fieldset>
      )}

      {item.groups.map((group) => {
        const count = countOf(group);
        return (
          <fieldset key={group.groupId}>
            <legend className="text-title">{group.name}</legend>
            <p className="text-caption text-on-surface-variant">
              {group.min === 0
                ? `Optional, up to ${group.max}`
                : group.min === group.max
                  ? `Choose ${group.min}`
                  : `Choose ${group.min} to ${group.max}`}
            </p>
            {group.choices.map((choice) => {
              const times = picked[choice.choiceId] ?? 0;
              const text = (
                <>
                  <span className="min-w-0 grow break-words">
                    {choice.name}
                    {choice.soldOut && ' (sold out)'}
                  </span>
                  {choice.unitPaise > 0 && (
                    <span className="shrink-0 whitespace-nowrap">+ {money(choice.unitPaise)}</span>
                  )}
                </>
              );
              // One of several is a tick. Where more may be chosen, one can be taken twice.
              return group.max === 1 ? (
                <label key={choice.choiceId} className={OPTION}>
                  <input
                    type={group.min === 1 ? 'radio' : 'checkbox'}
                    name={group.groupId}
                    className="size-5 accent-primary"
                    checked={times > 0}
                    disabled={choice.soldOut || !canAdd}
                    onChange={(e) =>
                      setPicked((was) => ({
                        ...was,
                        ...Object.fromEntries(group.choices.map((c) => [c.choiceId, 0])),
                        [choice.choiceId]: e.target.checked ? 1 : 0,
                      }))
                    }
                  />
                  {text}
                </label>
              ) : (
                <div key={choice.choiceId} className={OPTION}>
                  {text}
                  <Stepper
                    label={choice.name}
                    text={String(times)}
                    less={times > 0 ? () => set(choice.choiceId, times - 1) : undefined}
                    more={
                      canAdd && !choice.soldOut && count < group.max
                        ? () => set(choice.choiceId, times + 1)
                        : undefined
                    }
                  />
                </div>
              );
            })}
          </fieldset>
        );
      })}

      {canAdd && (
        <>
          <Field
            label="Note for the kitchen"
            value={note}
            maxLength={300}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="sticky bottom-0 flex flex-col gap-2 border-t border-outline-variant bg-surface-bright pt-3">
            {problem && (
              <p role="alert" className="text-error">
                {problem}
              </p>
            )}
            <div className="flex items-center justify-between gap-3">
              <span>{weighed ? 'Weight' : 'How many'}</span>
              <Stepper
                label={weighed ? 'weight' : 'quantity'}
                text={weighed ? grams(quantity) : String(quantity)}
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
              busy={busy}
              disabled={missing !== undefined || unit === null}
              onClick={() => void send()}
            >
              {missing ? `Choose ${missing.name}` : `${addWord} · ${money(total)}`}
            </Button>
          </div>
        </>
      )}
    </Sheet>
  );
}
