import { Button, Empty, Select, Table } from '@flicker/ui';
import { useState } from 'react';
import type { Items as Figures } from '../figures';
import { Hint, Part } from './common';
import { exact, plural, soldText, sortItems, type Order } from './model';

const FIRST = 50;
const ORDERS = [
  { value: 'sold', label: 'Most sold' },
  { value: 'value', label: 'Highest sales' },
] as const;

export function Items({ data: { source, items, unsold } }: { data: Figures }) {
  const [order, setOrder] = useState<Order>('sold');
  const [all, setAll] = useState(false);
  if (source === null) {
    return (
      <Empty title="No dishes to count">Turn on Billing or Orders to see what was sold.</Empty>
    );
  }
  const sorted = sortItems(items, order);
  const shown = all ? sorted : sorted.slice(0, FIRST);
  return (
    <>
      {items.length === 0 ? (
        <Empty title="Nothing sold on these days" />
      ) : (
        <div className="flex max-w-2xl flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <Hint>
              {source === 'bills'
                ? 'From the bills, after discounts and before tax.'
                : 'From the orders, before discounts and tax.'}
            </Hint>
            <Select
              label="Sort by"
              value={order}
              options={ORDERS}
              onChange={setOrder}
              className="w-40 print:hidden"
            />
          </div>
          <Table
            caption="Items sold"
            rows={[...shown]}
            rowKey={(i) => JSON.stringify([i.name, i.variantName, i.unit])}
            columns={[
              {
                head: 'Item',
                cell: (i) => (
                  <span className="break-words">
                    {i.name}
                    {i.variantName !== null && (
                      <span className="text-on-surface-variant"> {i.variantName}</span>
                    )}
                  </span>
                ),
              },
              {
                head: 'Sold',
                numeric: true,
                cell: (i) => <span className="whitespace-nowrap tabular-nums">{soldText(i)}</span>,
              },
              {
                head: 'Sales',
                numeric: true,
                cell: (i) => <span className="tabular-nums">{exact(i.amountPaise)}</span>,
              },
            ]}
          />
          {shown.length < sorted.length && (
            <Button look="secondary" className="self-start" onClick={() => setAll(true)}>
              Show all {plural(sorted.length, 'item')}
            </Button>
          )}
        </div>
      )}
      {unsold !== null && unsold.length > 0 && (
        <div className="max-w-2xl">
          <Part title="On the menu now, not sold on these days">
            <ul className="columns-2 gap-x-8 sm:columns-3">
              {unsold.map((name) => (
                <li key={name} className="break-inside-avoid py-0.5 break-words">
                  {name}
                </li>
              ))}
            </ul>
          </Part>
        </div>
      )}
    </>
  );
}
