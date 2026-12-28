import type { ReactNode } from 'react';
import { cx } from './cx';

export type Column<Row> = {
  head: string;
  cell: (row: Row) => ReactNode;
  /** Money and counts line up on the right. */
  numeric?: boolean;
};

export type TableProps<Row> = {
  /** Names the table for screen readers. */
  caption: string;
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
};

/** A wide table scrolls inside its own box, so the page never scrolls sideways. */
export function Table<Row>({ caption, columns, rows, rowKey }: TableProps<Row>) {
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      className="overflow-x-auto rounded-md border border-outline-variant bg-surface-bright"
    >
      <table className="w-full border-collapse text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th
                key={c.head}
                scope="col"
                className={cx(
                  'px-2 py-3 text-label text-on-surface-variant',
                  c.numeric && 'text-right',
                )}
              >
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className="border-t border-outline-variant">
              {columns.map((c) => (
                <td
                  key={c.head}
                  className={cx('h-touch px-2 py-2 sm:px-3', c.numeric && 'text-right')}
                >
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
