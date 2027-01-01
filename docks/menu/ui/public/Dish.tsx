import { cx, QuickAdd } from '@flicker/ui';
import type { PublicItem } from '../../client/public-menu';
import { DietMark } from './common';
import { MAX_PIECES, oneTap, type Line } from './order';
import { priceText, takeawayOnly } from './prices';

/** One dish on the public menu. Its name opens what there is to know and choose. */
export function Dish({
  item,
  atTable,
  ordering,
  lines,
  full,
  plusTax,
  onOpen,
  onCount,
}: {
  item: PublicItem;
  atTable: boolean;
  /** It can go in an order made on this page. */
  ordering: boolean;
  /** What is picked of it. */
  lines: readonly Line[];
  /** The order has as many lines as a message can carry. */
  full: boolean;
  plusTax: boolean;
  onOpen: () => void;
  onCount: (count: number) => void;
}) {
  const quick = ordering && oneTap(item, atTable) && (lines.length > 0 || !full);
  const picked =
    item.unit === 'piece' && lines.length > 0 ? lines.reduce((sum, l) => sum + l.quantity, 0) : 0;
  const price = (
    <>
      <span className="block text-label-lg">{priceText(item)}</span>
      {plusTax && <span className="block text-caption">+ tax</span>}
      {item.soldOut && <span className="block text-label">Sold out</span>}
    </>
  );

  return (
    <div className="flex items-center">
      <button
        type="button"
        onClick={onOpen}
        className={cx(
          'flex min-w-0 grow gap-3 px-4 py-3 text-left -outline-offset-2',
          ordering && 'items-center',
          item.soldOut && 'text-on-surface-variant',
        )}
      >
        <span className={cx('pt-1', ordering && 'self-start')}>
          <DietMark diet={item.diet} />
        </span>
        <span className="min-w-0 grow">
          <span className="block break-words text-body-lg font-semibold">{item.name}</span>
          {item.description && (
            <span className="line-clamp-2 break-words text-on-surface-variant">
              {item.description}
            </span>
          )}
          {takeawayOnly(item) && <span className="block text-caption">Takeaway only</span>}
          {ordering && price}
        </span>
        {!ordering && <span className="shrink-0 text-right">{price}</span>}
        {ordering && !quick && (
          <span
            className={cx(
              'flex min-h-touch shrink-0 items-center rounded px-4 text-label-lg',
              lines.length > 0
                ? 'bg-primary-container text-on-primary-container'
                : 'bg-surface-high text-primary',
            )}
          >
            {picked > 0 ? `${picked} picked` : lines.length > 0 ? 'Picked' : 'Add'}
          </span>
        )}
      </button>
      {quick && (
        <div className="pr-4">
          <QuickAdd
            name={item.name}
            count={lines[0]?.quantity ?? 0}
            most={MAX_PIECES}
            onCount={onCount}
          />
        </div>
      )}
    </div>
  );
}
