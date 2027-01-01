import { useDeviceRecords, useServer, useSignedIn, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Empty, Field, PageHeader } from '@flicker/ui';
import { Search, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { amountText } from '../rules';
import {
  Hint,
  Line,
  LIST,
  OfflineNote,
  PAGE,
  Pick,
  ROW,
  SECOND,
  useUnsent,
  Waiting,
} from './common';
import { CountPage } from './CountPage';
import { FilePage } from './FilePage';
import { ItemPage, NewItem } from './ItemPage';
import {
  itemHref,
  ITEMS_PATH,
  LIST_HREF,
  nameKey,
  PURCHASES_HREF,
  RECIPES_HREF,
  unsentCount,
  withUnsent,
  type Item,
  type Items,
} from './model';
import { WastedPage, WastePage } from './Waste';

/** The list, and the pages under it. Counting and wastage need what it holds, also without internet. */
export default function StockScreen({ canChange, rest }: ScreenProps) {
  const { can } = useSignedIn();
  const manages = can('stock.manage');
  // What is on the list, and what a dish uses, is the same at every outlet.
  const lists = can('stock.list');
  const loaded = useServer<Items>(ITEMS_PATH, { live: true, liveEveryMs: 3_000, keep: true });
  const records = useDeviceRecords();
  const { reload } = loaded;
  useUnsent(() => reload());
  const [page = '', id = ''] = rest.split('/');
  if (page === 'wasted') return <WastedPage manages={manages} />;
  if (!loaded.data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Stock" {...(page === '' ? {} : { back: LIST_HREF })} />
        <Waiting error={loaded.error} reload={() => reload()} />
      </div>
    );
  }
  const items = withUnsent(loaded.data.items, records ?? []);
  const unsent = unsentCount(records);
  const props = { items, unsent, reload: () => reload() };
  if (page === 'item' && id !== '') {
    return (
      <ItemPage key={id} id={id} canChange={canChange} manages={manages} lists={lists} {...props} />
    );
  }
  if (canChange) {
    if (page === 'count') return <CountPage only={id} {...props} />;
    if (page === 'waste') return <WastePage only={id} {...props} />;
    if (page === 'new' && lists) return <NewItem />;
    if (page === 'file' && lists) return <FilePage {...props} />;
  }
  return (
    <List
      key={page}
      items={items}
      unsent={unsent}
      loadedAt={loaded.loadedAt}
      startLow={page === 'low'}
      canChange={canChange}
      manages={manages}
      lists={lists}
    />
  );
}

function List({
  items,
  unsent,
  loadedAt,
  startLow,
  canChange,
  manages,
  lists,
}: {
  items: readonly Item[];
  unsent: number;
  loadedAt: number | undefined;
  startLow: boolean;
  canChange: boolean;
  manages: boolean;
  lists: boolean;
}) {
  const [show, setShow] = useState<'all' | 'low'>(startLow ? 'low' : 'all');
  const [search, setSearch] = useState('');
  const low = items.filter((one) => one.isLow);
  const found = (show === 'low' ? low : items).filter((one) =>
    nameKey(one.name).includes(nameKey(search)),
  );
  return (
    <div className={PAGE}>
      <PageHeader title="Stock" />
      <OfflineNote since={loadedAt}>You can still count and record wastage.</OfflineNote>
      {unsent > 0 && <Hint>What you saved here sends when the internet is back.</Hint>}
      {items.length === 0 ? (
        <Empty title="Nothing on the list yet">
          {lists
            ? 'Add what you buy and use, one by one or from a file.'
            : 'A manager adds what you buy and use.'}
        </Empty>
      ) : (
        <>
          {canChange && (
            <div className="flex flex-wrap gap-2">
              <a href={`${LIST_HREF}/count`} className={SECOND}>
                Count stock
              </a>
              <a href={`${LIST_HREF}/waste`} className={SECOND}>
                Record wastage
              </a>
            </div>
          )}
          <div className="flex flex-col gap-3">
            {items.length > 8 && (
              <Field
                label="Find an item"
                type="search"
                prefix={<Search aria-hidden className="size-5" />}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
            <Pick
              label="Show"
              value={show}
              options={[
                { value: 'all', label: `All ${items.length}` },
                { value: 'low', label: `Low ${low.length}` },
              ]}
              onChange={setShow}
            />
          </div>
          {found.length === 0 ? (
            <Hint>{search.trim() === '' ? 'Nothing is low.' : 'Nothing matches.'}</Hint>
          ) : (
            <ul aria-label="Items" className={LIST}>
              {found.map((one) => (
                <Line
                  key={one.id}
                  href={itemHref(one.id)}
                  name={one.name}
                  {...(one.isLow ? { under: <LowMark item={one} /> } : {})}
                  end={<span className="text-label-lg">{amountText(one.amount, one.unit)}</span>}
                />
              ))}
            </ul>
          )}
        </>
      )}
      <ul aria-label="More" className={LIST}>
        {lists && canChange && (
          <>
            <Link href={`${LIST_HREF}/new`}>Add an item</Link>
            <Link href={`${LIST_HREF}/file`}>Add items from a file</Link>
          </>
        )}
        <Link href={`${LIST_HREF}/wasted`}>What was wasted</Link>
        {manages && (
          <>
            <Link href={PURCHASES_HREF}>Purchases</Link>
            {lists && <Link href={RECIPES_HREF}>Recipes</Link>}
          </>
        )}
      </ul>
    </div>
  );
}

const Link = ({ href, children }: { href: string; children: ReactNode }) => (
  <li>
    <a href={href} className={`${ROW} text-label-lg text-primary`}>
      {children}
    </a>
  </li>
);

export const LowMark = ({ item }: { item: Item }) => (
  <span className="flex items-center gap-1.5 text-label text-secondary">
    <TriangleAlert aria-hidden className="size-4 shrink-0" />
    {item.amount < 0
      ? 'Less than nothing. Count it'
      : item.low === null
        ? 'Low'
        : `Low, the mark is ${amountText(item.low, item.unit)}`}
  </span>
);
