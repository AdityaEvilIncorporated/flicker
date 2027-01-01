import { leaveTo, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, Empty, Field, PageHeader, Stepper, useToast } from '@flicker/ui';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { billOf, taxClassOf } from '../calc';
import { KINDS } from '../rules';
import {
  Foot,
  Group,
  Hint,
  PAGE,
  Pick,
  Problem,
  problemText,
  useRecordId,
  useSaveHere,
  useWork,
} from './common';
import {
  DRINKS_HREF,
  KIND_NAMES,
  nameKey,
  ROUND_KIND,
  rupees,
  sellingNow,
  tabHref,
  TABS_HREF,
  tabTitle,
  type Now,
  type Tab,
} from './model';
import { SellingNote, useClock } from './now';

const MOST = 99;
const NO_TABLE = 'No table';

/** Drinks for a tab, or for a new one: then whose it is and that somebody looked at the age. */
export function PourPage({
  now,
  tab,
  unsent,
  reload,
}: {
  now: Now;
  tab: Tab | undefined;
  unsent: number;
  reload: () => void;
}) {
  const { can } = useSignedIn();
  const at = useClock();
  const [newId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [table, setTable] = useState(NO_TABLE);
  const [isOldEnough, setOldEnough] = useState(false);
  const [search, setSearch] = useState('');
  const [counts, setCounts] = useState<Readonly<Record<string, { id: string; count: number }>>>({});
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const saveHere = useSaveHere(unsent);
  const toast = useToast();
  const { run, busy } = useWork();

  const label = name.trim() || null;
  const tableName = table === NO_TABLE ? null : table;
  const isNew = tab === undefined;
  const hasName = !isNew || label !== null || tableName !== null;
  const all = now.drinks.flatMap((drink) => drink.sizes.map((size) => ({ drink, size })));
  const chosen = all.flatMap(({ drink, size }) => {
    const one = counts[size.id];
    return one === undefined ? [] : [{ drink, size, ...one }];
  });
  const pieces = chosen.reduce((sum, one) => sum + one.count, 0);
  const total = billOf(
    chosen.map(({ drink, size, count }) => ({
      ...{ name: drink.name, sizeName: size.name, count, unitPaise: size.pricePaise },
      taxClass: taxClassOf(drink.taxBp, now.rules?.taxInside ?? false),
    })),
  ).totalPaise;
  const isOpen = sellingNow(now, at)?.open === true;

  const set = (sizeId: string, count: number) => {
    const { [sizeId]: before, ...others } = counts;
    const id = before?.id ?? crypto.randomUUID();
    setCounts(count === 0 ? others : { ...others, [sizeId]: { id, count } });
  };
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const tabId = tab?.id ?? newId;
        const body = {
          tabId,
          opens: isNew ? { label, tableName, ageConfirmed: true } : null,
          lines: chosen.map(({ id, size, count }) => ({
            ...{ id, sizeId: size.id, count, unitPaise: size.pricePaise },
          })),
        };
        const title = tabTitle(tab ?? { label, tableName });
        const words = chosen.map((one) => `${one.count}× ${one.drink.name} ${one.size.name}`);
        const shown = `${title}: ${words.join(', ')}`.slice(0, 200).trim();
        const how = await saveHere(ROUND_KIND, '/rounds', { ...body, shown }, recordId(body));
        reload();
        toast(how === 'sent' ? `Added to ${title}` : 'Saved on this device');
        leaveTo(tabHref(tabId));
      },
      (error) => {
        setProblem(problemText(error));
        reload();
      },
    );

  const back = isNew ? TABS_HREF : tabHref(tab.id);
  const wanted = nameKey(search);
  return (
    <div className={PAGE}>
      <PageHeader title={isNew ? 'New tab' : `Add to ${tabTitle(tab)}`} back={back} />
      <SellingNote now={now} at={at} isOwner={can('subscription.manage')} />
      {now.drinks.length === 0 ? (
        <Empty
          title="No drinks yet"
          {...(can('menu.manage')
            ? { action: <Button onClick={() => leaveTo(DRINKS_HREF)}>Add drinks</Button> }
            : {})}
        >
          A manager adds them with their sizes and prices.
        </Empty>
      ) : (
        <>
          {isNew && (
            <div className="flex flex-col gap-3">
              {now.tables.length > 0 && (
                <div className="flex flex-col gap-1">
                  <p className="text-label">Table</p>
                  <Pick
                    label="Table"
                    value={table}
                    options={[NO_TABLE, ...now.tables].map((value) => ({ value, label: value }))}
                    onChange={setTable}
                  />
                </div>
              )}
              <Field
                label={now.tables.length > 0 ? 'Name, if it helps' : 'Name'}
                hint="Such as Arjun, or window seat. It is deleted when the tab is paid."
                maxLength={60}
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
          )}
          {now.drinks.length > 8 && (
            <Field
              label="Find a drink"
              type="search"
              prefix={<Search aria-hidden className="size-5" />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
          {KINDS.map((kind) => {
            const shown = all.filter(
              ({ drink }) => drink.kind === kind && nameKey(drink.name).includes(wanted),
            );
            return (
              <Group key={kind} title={KIND_NAMES[kind]} count={shown.length}>
                {shown.map(({ drink, size }) => {
                  const count = counts[size.id]?.count ?? 0;
                  return (
                    <li key={size.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
                      <span className="min-w-0 grow">
                        <span className="block text-label-lg break-words">{drink.name}</span>
                        <span className="block text-caption text-on-surface-variant">
                          {size.name}
                          {size.ml === null ? '' : `, ${size.ml} ml`}, {rupees(size.pricePaise)}
                        </span>
                      </span>
                      <Stepper
                        label={`${drink.name} ${size.name}`}
                        text={String(count)}
                        less={count === 0 ? undefined : () => set(size.id, count - 1)}
                        more={count === MOST || !isOpen ? undefined : () => set(size.id, count + 1)}
                      />
                    </li>
                  );
                })}
              </Group>
            );
          })}
          {isNew && now.rules && (
            <div className="panel px-4 py-2">
              <Checkbox
                label={`Everyone drinking is ${now.rules.legalAge} or older`}
                hint="Look at an ID if you are not sure. We keep who confirmed it and when, and nothing about the guests."
                checked={isOldEnough}
                onChange={setOldEnough}
              />
            </div>
          )}
          {!now.rules?.taxInside && pieces > 0 && <Hint>The total includes the state tax.</Hint>}
          <Problem text={problem} />
          <Foot>
            <Button
              block
              busy={busy}
              disabled={pieces === 0 || !isOpen || !hasName || (isNew && !isOldEnough)}
              onClick={() => void save()}
            >
              {pieces === 0
                ? isNew
                  ? 'Open tab'
                  : 'Add drinks'
                : !hasName
                  ? 'Give it a name'
                  : isNew && !isOldEnough
                    ? 'Confirm the age'
                    : `${isNew ? 'Open tab' : 'Add'}, ${pieces === 1 ? '1 drink' : `${pieces} drinks`}, ${rupees(total)}`}
            </Button>
          </Foot>
        </>
      )}
    </div>
  );
}
