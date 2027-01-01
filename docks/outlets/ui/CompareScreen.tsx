import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Empty, PageHeader, Table } from '@flicker/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  averagePaise,
  beside,
  spanOf,
  together,
  type Comparison,
  type OutletSales,
  type PeriodKind,
} from '../figures';
import { Hint, Waiting } from './common';
import { compareHref, KINDS, OUTLETS_PATH, periodText, readPeriod, rupees, today } from './model';

const STEP = 'grid size-touch shrink-0 place-items-center rounded bg-surface-high';

/** The address says day, week or month, and which one. */
export default function CompareScreen({ rest }: ScreenProps) {
  const now = today();
  const { kind, day } = readPeriod(rest, now);
  const { fromDay, toDay } = spanOf(kind, day);
  const last = toDay >= now;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <PageHeader title="Compare outlets" />
      <div role="group" aria-label="Length" className="flex flex-wrap gap-2">
        {KINDS.map(({ value, label }) => (
          <a
            key={value}
            href={compareHref(value, day)}
            aria-current={value === kind ? 'true' : undefined}
            className="pick"
          >
            {label}
          </a>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <a href={compareHref(kind, beside(kind, day, -1))} aria-label="Before" className={STEP}>
          <ChevronLeft aria-hidden className="size-5" />
        </a>
        <h2
          aria-live="polite"
          className="min-w-0 grow text-center text-title sm:grow-0 sm:min-w-60"
        >
          {periodText(kind, day, now)}
        </h2>
        {last ? (
          <span className="size-touch shrink-0" />
        ) : (
          <a href={compareHref(kind, beside(kind, day, 1))} aria-label="After" className={STEP}>
            <ChevronRight aria-hidden className="size-5" />
          </a>
        )}
      </div>
      <Figures key={`${fromDay} ${toDay}`} {...{ kind, fromDay, toDay }} />
    </div>
  );
}

function Figures({ kind, fromDay, toDay }: { kind: PeriodKind; fromDay: string; toDay: string }) {
  const { data, error, reload } = useServer<Comparison>(
    `${OUTLETS_PATH}/compare?fromDay=${fromDay}&toDay=${toDay}`,
  );
  if (!data) return <Waiting error={error} reload={() => reload()} />;
  const { source, outlets } = data;
  if (source === null) {
    return (
      <Empty title="Nothing to compare">
        Sales come from Billing, or from Orders. Both are switched off.
      </Empty>
    );
  }
  if (outlets.every((o) => o.salesPaise === 0 && !o.orders && !o.bills)) {
    return <Hint>Nothing was sold {kind === 'day' ? 'on this day' : `in this ${kind}`}.</Hint>;
  }
  const all = together(outlets);
  const rows = [...outlets].sort((a, b) => b.salesPaise - a.salesPaise);
  const strong = (row: OutletSales, text: string) =>
    row.outletId === '' ? <strong className="text-label-lg">{text}</strong> : text;
  const count = (row: OutletSales) => row.orders ?? row.bills ?? 0;
  return (
    <>
      <Table<OutletSales>
        caption="Outlets side by side"
        rows={outlets.length > 1 ? [...rows, all] : rows}
        rowKey={(row) => row.outletId}
        columns={[
          {
            head: 'Outlet',
            cell: (row) => strong(row, row.closed ? `${row.name} (closed)` : row.name),
          },
          { head: 'Sales', numeric: true, cell: (row) => strong(row, rupees(row.salesPaise)) },
          {
            head: all.orders === null ? 'Bills' : 'Orders',
            numeric: true,
            cell: (row) => strong(row, String(count(row))),
          },
          {
            head: source === 'bills' ? 'Average bill' : 'Average order',
            numeric: true,
            cell: (row) => {
              const average = averagePaise(row);
              return strong(row, average === null ? 'None' : rupees(average));
            },
          },
        ]}
      />
      <Hint>
        {source === 'bills'
          ? 'Sales are bills with tax. Cancelled bills do not count.'
          : 'Sales are what was ordered, because Billing is off.'}
      </Hint>
    </>
  );
}
