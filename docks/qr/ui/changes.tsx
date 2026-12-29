import { formatPaise } from '@flicker/money';
import { cx } from '@flicker/ui';

/** What staff ask the guests to agree to. The same for the diner's phone and the staff's screen. */
export interface Change {
  readonly changeId: string;
  readonly kind: 'edit' | 'add';
  readonly status:
    'waiting' | 'agreed' | 'confirmed_at_table' | 'declined' | 'withdrawn' | 'closed';
  readonly lines: readonly ChangeLine[];
  readonly note: string | null;
  readonly reason: string | null;
  readonly totalPaise: number;
}

export interface Dispute {
  readonly disputeId: string;
  readonly lineId: string;
  readonly lineName: string;
}

type Amount =
  | { readonly unit: 'piece'; readonly count?: number; readonly grams?: undefined }
  | { readonly unit: 'gram'; readonly grams?: number; readonly count?: undefined };

interface Shown {
  readonly lineId: string;
  readonly name: string;
  readonly variantName: string | null;
  readonly amount: {
    readonly unit: 'piece' | 'gram';
    readonly count?: number;
    readonly grams?: number;
  };
  readonly linePaise: number;
}

export interface ChangeLine extends Shown {
  readonly amount: Amount;
  readonly choices: readonly { readonly name: string; readonly count: number }[];
  readonly note: string | null;
}

interface OrderNow {
  readonly changes: readonly Change[];
  readonly totalPaise: number;
  readonly note?: string | null;
  readonly lines: readonly (Shown & { readonly cancelled: unknown })[];
}

export const waitingChange = (order: OrderNow) => order.changes.find((c) => c.status === 'waiting');

export const wasConfirmedAtTable = (order: OrderNow) =>
  order.changes.some((c) => c.status === 'confirmed_at_table');

/** What the whole order comes to once the change is agreed. */
export const totalAfter = (order: OrderNow, change: Change) =>
  change.kind === 'edit' ? change.totalPaise : order.totalPaise + change.totalPaise;

const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
const text = ({ amount, name, variantName }: Shown) =>
  `${amount.unit === 'gram' ? `${amount.grams ?? 0} g` : `${amount.count ?? 1} ×`} ${name}${
    variantName === null ? '' : ` (${variantName})`
  }`;

/** The order as it would be: what goes is struck through, what is new stands out, in words too. */
export function ChangeLines({ order, change }: { order: OrderNow; change: Change }) {
  const now = new Map(order.lines.filter((l) => l.cancelled === null).map((l) => [l.lineId, l]));
  const next = new Set(change.lines.map((l) => l.lineId));
  const gone = change.kind === 'add' ? [] : [...now.values()].filter((l) => !next.has(l.lineId));
  return (
    <ul
      aria-label="The change"
      className="divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright"
    >
      {gone.map((line) => (
        <li key={line.lineId} className="flex justify-between gap-3 p-3">
          <span className="min-w-0 break-words">
            <del>{text(line)}</del>
            <span className="block text-caption">Taken off</span>
          </span>
          <del className="shrink-0">{rupees(line.linePaise)}</del>
        </li>
      ))}
      {change.lines.map((line) => {
        const old = now.get(line.lineId);
        const differs =
          old === undefined || text(old) !== text(line) || old.linePaise !== line.linePaise;
        const word =
          old === undefined
            ? 'New'
            : text(old) === text(line)
              ? `New price, was ${rupees(old.linePaise)}`
              : 'Changed';
        const extras = [
          line.choices.map((c) => (c.count > 1 ? `${c.count} × ${c.name}` : c.name)).join(', '),
          line.note ?? '',
        ].filter((t) => t !== '');
        return (
          <li key={line.lineId} className="flex justify-between gap-3 p-3">
            <span className="min-w-0 break-words">
              {old !== undefined && text(old) !== text(line) && (
                <del className="block text-on-surface-variant">{text(old)}</del>
              )}
              <span className={cx(differs && 'font-semibold text-primary')}>{text(line)}</span>
              {extras.map((extra) => (
                <span key={extra} className="block text-caption text-on-surface-variant">
                  {extra}
                </span>
              ))}
              {differs && <span className="block text-caption">{word}</span>}
            </span>
            <span className={cx('shrink-0', differs && 'font-semibold')}>
              {rupees(line.linePaise)}
            </span>
          </li>
        );
      })}
      {change.kind === 'edit' && order.note !== undefined && change.note !== order.note && (
        <li className="p-3">Note: {change.note ?? 'taken off'}</li>
      )}
    </ul>
  );
}
