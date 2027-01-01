import { cx } from '@flicker/ui';
import {
  Armchair,
  BellRing,
  Check,
  CircleCheckBig,
  Circle,
  ReceiptText,
  TriangleAlert,
} from 'lucide-react';
import { memo } from 'react';
import {
  freeLine,
  partyLine,
  rupees,
  since,
  TILE,
  TO_ACCEPT,
  type Sitting,
  type Table,
  type TileState,
} from './model';

const MARK: Record<TileState, { word: string; Icon: typeof Circle }> = {
  free: { word: 'Free', Icon: Circle },
  seated: { word: 'Seated', Icon: Armchair },
  new_order: { word: 'New order', Icon: BellRing },
  ready: { word: 'Ready', Icon: CircleCheckBig },
  bill_due: { word: 'Bill due', Icon: ReceiptText },
  paid: { word: 'Paid', Icon: Check },
  overdue: { word: 'Overdue', Icon: TriangleAlert },
};

interface TileProps {
  name: string;
  state: TileState;
  line: string;
  foot: string;
  href?: string | undefined;
  onClick?: (() => void) | undefined;
  current: boolean;
  practice: boolean;
}

/** Drawn again only when what it says changes, so a full floor stays quick on a small phone. */
const Tile = memo(
  function Tile({ name, state, line, foot, href, onClick, current, practice }: TileProps) {
    const { word, Icon } = MARK[state];
    const look = cx(
      'flex h-32 w-full flex-col justify-between rounded-lg border-2 px-3 py-2.5 text-left',
      TILE[state],
      // Its edge stays visible in every colour, so it is never taken for a real table.
      practice && 'border-dashed',
      practice && 'border-current!',
      current && 'outline-3 outline-offset-1 outline-primary',
    );
    const inside = (
      <>
        <span className="flex items-start justify-between gap-1">
          <span className="figure min-w-0 truncate text-display">{name}</span>
          <span className="flex shrink-0 items-center gap-1 pt-1 text-label">
            <Icon aria-hidden className="size-4" />
            {word}
          </span>
        </span>
        <span className="flex flex-col">
          <span className="truncate">{line}</span>
          <span className="min-h-5 truncate text-label">{foot}</span>
        </span>
      </>
    );
    if (href !== undefined) {
      return (
        <a href={href} aria-current={current ? 'true' : undefined} className={look}>
          {inside}
        </a>
      );
    }
    return (
      <button type="button" onClick={onClick} disabled={!onClick} className={look}>
        {inside}
      </button>
    );
  },
  (a, b) =>
    a.name === b.name &&
    a.state === b.state &&
    a.line === b.line &&
    a.foot === b.foot &&
    a.href === b.href &&
    a.current === b.current &&
    a.practice === b.practice &&
    !a.onClick === !b.onClick,
);

export function TableGrid({
  label,
  tables,
  sittings,
  now,
  current,
  hrefOf,
  onFree,
  practice = false,
}: {
  label: string;
  tables: readonly Table[];
  sittings: ReadonlyMap<string, Sitting>;
  now: number;
  /** The party that is open beside the floor. */
  current?: string | undefined;
  hrefOf: (sittingId: string) => string;
  /** Missing when this person cannot seat anyone now. */
  onFree?: ((tableId: string) => void) | undefined;
  practice?: boolean;
}) {
  return (
    <ul
      aria-label={label}
      className={cx(
        'grid gap-2 lg:gap-3',
        // The names of practice tables are long. There are only two.
        practice
          ? 'sm:grid-cols-2'
          : [
              'grid-cols-2 sm:grid-cols-3',
              // Beside an open table there is less room.
              current === undefined ? 'md:grid-cols-4' : 'lg:grid-cols-2 xl:grid-cols-3',
            ].join(' '),
      )}
    >
      {tables.map((table) => {
        const party = table.sittingId === null ? undefined : sittings.get(table.sittingId);
        const others = party?.tables.filter((t) => t.tableId !== table.id) ?? [];
        return (
          <li key={table.id}>
            <Tile
              name={table.name}
              state={table.state}
              line={party ? partyLine(party) : freeLine(table)}
              foot={
                party
                  ? [
                      // Whatever else the line above says first.
                      party.waitingOrders > 0 && partyLine(party) !== TO_ACCEPT
                        ? TO_ACCEPT
                        : undefined,
                      party.unsent ? 'Not sent yet' : undefined,
                      party.notes?.length ? 'Check' : undefined,
                      others.length > 0
                        ? `with ${others.map((t) => t.name).join(', ')}`
                        : undefined,
                      party.owedPaise === null ? undefined : rupees(party.owedPaise),
                      since(party.startedAt, now),
                    ]
                      .filter(Boolean)
                      .join(', ')
                  : (table.waitingOrders ?? 0) > 0 && freeLine(table) !== TO_ACCEPT
                    ? TO_ACCEPT
                    : table.unsent
                      ? 'Not sent yet'
                      : onFree
                        ? 'Tap to seat'
                        : ''
              }
              href={party && hrefOf(party.sittingId)}
              onClick={!party && onFree ? () => onFree(table.id) : undefined}
              current={party !== undefined && party.sittingId === current}
              practice={practice}
            />
          </li>
        );
      })}
    </ul>
  );
}
