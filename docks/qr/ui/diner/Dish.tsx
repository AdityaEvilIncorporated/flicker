import type { MenuItem } from '@flicker/schemas';
import { cx, DietMark, QuickAdd } from '@flicker/ui';
import { useRef, useState } from 'react';
import type { Change } from './CartView';
import { MAX_PIECES, priceText, type CartItem } from './data';

/** Nothing to choose: one tap is enough to order it. */
const simple = (item: MenuItem) =>
  item.soldBy === 'piece' && item.variants.length === 0 && item.groups.length === 0;

/**
 * How many of a simple dish the table has, and how to change that from the menu. Quick taps are
 * counted at once and sent one after the other, so none is lost on a slow connection.
 */
function useCount(item: MenuItem, line: CartItem | undefined, change: Change) {
  const have = line?.amount.count ?? 0;
  const [wanted, setWanted] = useState<number>();
  const [problem, setProblem] = useState<string>();
  const goal = useRef(0);
  const sending = useRef(false);

  const set = async (count: number) => {
    goal.current = count;
    setWanted(count);
    if (sending.current) return;
    sending.current = true;
    setProblem(undefined);
    let now = have;
    let lineId = line?.lineId ?? '';
    let failed: string | undefined;
    while (failed === undefined && now !== goal.current) {
      const next = goal.current;
      const amount = { unit: 'piece', count: next } as const;
      if (next === 0) {
        failed = await change(`/cart/items/${lineId}`, 'DELETE');
      } else if (now === 0) {
        lineId = crypto.randomUUID();
        const { itemId } = item;
        failed = await change('/cart/items', 'POST', {
          item: { lineId, itemId, variantId: null, choices: [], amount, note: null },
        });
      } else {
        failed = await change(`/cart/items/${lineId}`, 'PATCH', { amount });
      }
      now = next;
    }
    sending.current = false;
    setWanted(undefined);
    setProblem(failed);
  };
  return { count: wanted ?? have, set, problem };
}

/** One dish on the menu. Its name opens what there is to know and choose. */
export function Dish({
  item,
  lines,
  canAdd,
  change,
  onOpen,
}: {
  item: MenuItem;
  /** What the table's cart has of it. */
  lines: readonly CartItem[];
  canAdd: boolean;
  change: Change;
  onOpen: () => void;
}) {
  const only = lines[0];
  const { count, set, problem } = useCount(item, only, change);
  // With a note, or twice in the cart, it has to be said which one is meant: that is the cart's work.
  const quick =
    canAdd && !item.soldOut && simple(item) && lines.length < 2 && (only?.note ?? null) === null;
  const inCart =
    item.soldBy === 'piece' ? lines.reduce((sum, l) => sum + (l.amount.count ?? 0), 0) : 0;

  return (
    <>
      <div className="flex items-center">
        <button
          type="button"
          onClick={onOpen}
          className={cx(
            'flex min-w-0 grow items-center gap-3 px-4 py-3 text-left -outline-offset-2',
            item.soldOut && 'text-on-surface-variant',
          )}
        >
          <span className="min-w-0 grow">
            <span className="flex items-start gap-2">
              <span className="pt-1">
                <DietMark diet={item.diet} />
              </span>
              <span className="break-words text-body-lg font-semibold">{item.name}</span>
            </span>
            {item.description && (
              <span className="line-clamp-2 break-words text-on-surface-variant">
                {item.description}
              </span>
            )}
            <span className="block text-label-lg">{priceText(item)}</span>
          </span>
          {!quick && (
            <span
              className={cx(
                'flex min-h-touch shrink-0 items-center rounded px-4 text-label-lg',
                lines.length > 0
                  ? 'bg-primary-container text-on-primary-container'
                  : item.soldOut || !canAdd
                    ? 'pr-0'
                    : 'bg-surface-high text-primary',
              )}
            >
              {item.soldOut
                ? 'Sold out'
                : lines.length > 0
                  ? inCart > 0
                    ? `${inCart} in cart`
                    : 'In cart'
                  : canAdd
                    ? 'Add'
                    : 'View'}
            </span>
          )}
        </button>
        {quick && (
          <div className="pr-4">
            <QuickAdd
              name={item.name}
              count={count}
              most={MAX_PIECES}
              onCount={(next) => void set(next)}
            />
          </div>
        )}
      </div>
      {problem && (
        <p role="alert" className="px-4 pb-3 text-error">
          {problem}
        </p>
      )}
    </>
  );
}
