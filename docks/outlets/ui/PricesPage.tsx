import { useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, DietMark, Empty, Field, PageHeader, Sheet, Toggle, useToast } from '@flicker/ui';
import type { OutletMenuItem } from '@flicker/schemas';
import { Search } from 'lucide-react';
import { useState } from 'react';
import type { OutletView } from '../figures';
import {
  Hint,
  LIST,
  Line,
  PAGE,
  PriceFields,
  Problem,
  problemText,
  useSend,
  useWork,
  Waiting,
} from './common';
import {
  allHref,
  outletHref,
  OUTLETS_PATH,
  pricesText,
  readTyped,
  refusalOf,
  samePrices,
  shownPrice,
  typedOf,
  type OutletMenu,
  type Typed,
} from './model';

/** Why this dish is not as the menu says, in a few words. */
function noteOf(item: OutletMenuItem): string | undefined {
  if (item.leftOut) return 'Not sold here';
  return item.prices.some((p) => p.own !== null) ? 'Own price' : undefined;
}

/** Every dish of the menu, with what this outlet does differently. */
export function PricesPage({ outlet, canChange }: { outlet: OutletView; canChange: boolean }) {
  const { data, error, reload } = useServer<OutletMenu>(`${OUTLETS_PATH}/${outlet.id}/menu`);
  const [search, setSearch] = useState('');
  const [differs, setDiffers] = useState(false);
  const [openId, setOpenId] = useState<string>();
  const header = <PageHeader title={`Prices at ${outlet.name}`} back={outletHref(outlet.id)} />;
  if (!data) {
    return (
      <div className={PAGE}>
        {header}
        {refusalOf(error)?.reason === 'not_available' ? (
          <Empty title="Menu is switched off">Prices and dishes come from Menu.</Empty>
        ) : (
          <Waiting error={error} reload={() => reload()} />
        )}
      </div>
    );
  }
  const all = data.categories.flatMap((c) => c.items);
  const own = all.filter((i) => noteOf(i) !== undefined).length;
  const words = search.trim().toLowerCase();
  const categories = data.categories
    .map((c) => ({
      ...c,
      items: c.items.filter(
        (i) => i.name.toLowerCase().includes(words) && (!differs || noteOf(i) !== undefined),
      ),
    }))
    .filter((c) => c.items.length > 0);
  const opened = all.find((i) => i.itemId === openId);
  return (
    <div className={PAGE}>
      {header}
      {all.length === 0 ? (
        <Empty title="No dishes yet">What you add to the menu is here too.</Empty>
      ) : (
        <>
          <Hint>This outlet uses the menu, unless you set something else for a dish here.</Hint>
          <div className="flex flex-col gap-3">
            {all.length > 8 && (
              <Field
                label="Find a dish"
                type="search"
                prefix={<Search aria-hidden className="size-5" />}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
            {own > 0 && (
              <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="pick"
                  aria-pressed={!differs}
                  onClick={() => setDiffers(false)}
                >
                  All {all.length}
                </button>
                <button
                  type="button"
                  className="pick"
                  aria-pressed={differs}
                  onClick={() => setDiffers(true)}
                >
                  Different here {own}
                </button>
              </div>
            )}
          </div>
          {categories.length === 0 && <Hint>Nothing matches.</Hint>}
        </>
      )}
      {categories.map((c) => (
        <section key={c.categoryId} aria-label={c.name} className="flex flex-col gap-2">
          <h2 className="text-title">{c.name}</h2>
          <ul className={LIST}>
            {c.items.map((item) => {
              const note = noteOf(item);
              return (
                <Line
                  key={item.itemId}
                  onClick={() => setOpenId(item.itemId)}
                  name={
                    <span className="flex items-baseline gap-2">
                      <span className="self-center">
                        <DietMark diet={item.diet} />
                      </span>
                      {item.name}
                    </span>
                  }
                  {...(note === undefined ? {} : { under: note })}
                  end={
                    <span className={item.leftOut ? 'text-on-surface-variant line-through' : ''}>
                      {shownPrice(item)}
                    </span>
                  }
                />
              );
            })}
          </ul>
        </section>
      ))}
      <Sheet
        open={opened !== undefined}
        title={opened?.name ?? ''}
        onClose={() => setOpenId(undefined)}
      >
        {opened && (
          <Dish
            key={opened.itemId}
            item={opened}
            outlet={outlet}
            canChange={canChange}
            onSaved={(whole) => {
              if (whole) setOpenId(undefined);
              reload();
            }}
          />
        )}
      </Sheet>
    </div>
  );
}

function Dish({
  item,
  outlet,
  canChange,
  onSaved,
}: {
  item: OutletMenuItem;
  outlet: OutletView;
  canChange: boolean;
  /** False: something was saved before the rest failed. */
  onSaved: (whole: boolean) => void;
}) {
  const toast = useToast();
  const send = useSend();
  const { can } = useSignedIn();
  const { run, busy } = useWork();
  const [soldHere, setSoldHere] = useState(!item.leftOut);
  const [typed, setTyped] = useState<Record<string, Typed>>(() =>
    Object.fromEntries(item.prices.map((p) => [p.targetId, typedOf(p.own)])),
  );
  const [problem, setProblem] = useState<string>();
  const [tried, setTried] = useState(false);
  const perKg = item.soldBy === 'weight';
  const read = item.prices.map((p) => ({
    ...p,
    ...readTyped(typed[p.targetId] ?? typedOf(p.own)),
  }));

  const save = () => {
    setTried(true);
    setProblem(undefined);
    if (read.some((p) => p.prices === undefined)) return;
    void run(
      async () => {
        if (soldHere === item.leftOut) {
          await send(`/${outlet.id}/left-out`, { itemId: item.itemId, leftOut: !soldHere });
        }
        for (const { targetId, own, prices = null } of read) {
          if (!samePrices(own, prices)) await send(`/${outlet.id}/price`, { targetId, prices });
        }
        onSaved(true);
        toast(`${item.name} is saved for ${outlet.name}`);
      },
      (error) => {
        setProblem(problemText(error));
        onSaved(false);
      },
    );
  };

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Toggle label="Sold here" checked={soldHere} disabled={!canChange} onChange={setSoldHere} />
      {soldHere &&
        read.map(({ targetId, size, shared, own, wrong }) => (
          <section
            key={targetId}
            aria-label={size ?? 'Price here'}
            className="flex flex-col gap-3 border-t border-outline-variant pt-4"
          >
            <h3 className="text-title">{size ?? 'Price here'}</h3>
            {canChange ? (
              <PriceFields
                typed={typed[targetId] ?? typedOf(own)}
                wrong={tried ? wrong : {}}
                channels={item.channels}
                perKg={perKg}
                menuPrice={pricesText(shared)}
                onChange={(next) => setTyped((was) => ({ ...was, [targetId]: next }))}
              />
            ) : (
              <p>{pricesText(own ?? shared)}</p>
            )}
            {canChange && can('menu.manage') && (
              <a
                href={allHref(outlet.id, targetId)}
                className="inline-flex min-h-touch items-center self-start text-label-lg text-primary"
              >
                Set a price for all outlets
              </a>
            )}
          </section>
        ))}
      <Problem text={problem} />
      {canChange && (
        <Button type="submit" busy={busy} block>
          Save
        </Button>
      )}
    </form>
  );
}
