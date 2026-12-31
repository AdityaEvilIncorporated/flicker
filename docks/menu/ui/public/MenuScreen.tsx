import { DinerSlot, type ScreenProps } from '@flicker/dock-sdk/ui';
import {
  cx,
  Empty,
  Loading,
  LookCover,
  LookLogo,
  NoInternet,
  ServerDown,
  useLook,
  Button,
} from '@flicker/ui';
import { useEffect, useState } from 'react';
import type { PublicItem, PublicMenu } from '../../client/public-menu';
import { DietMark, DIETS } from './common';
import { ItemSheet } from './ItemSheet';
import { menuAddress, usePublicMenu } from './load';
import { unanswered } from './SendHere';
import {
  canOrder,
  findItem,
  MAX_LINES,
  money,
  priceLine,
  priceOrder,
  withLine,
  type Line,
} from './order';
import { OrderSheet } from './OrderSheet';
import { priceText, takeawayOnly } from './prices';
import { readAddress, tableLabel } from './table';

type Diet = PublicItem['diet'];

const CHIP =
  'inline-flex min-h-touch shrink-0 items-center gap-2 rounded-full border px-4 text-label-lg whitespace-nowrap';

const clock = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

/** The menu behind a printed code, which may have been printed for one table. */
export default function MenuScreen({ rest }: ScreenProps) {
  const { code, table } = readAddress(rest);
  // A new code is a new restaurant, or another table: nothing picked or filtered may stay.
  return <CodeMenu key={rest} code={code} table={table} />;
}

function CodeMenu({ code, table }: { code: string; table: string }) {
  const { menu, at, fresh, inApp, calls, takeawayInApp, problem, reload } = usePublicMenu(
    code,
    table !== '',
  );
  useEffect(() => {
    if (menu) document.title = menu.restaurant;
  }, [menu]);

  if (problem === 'gone') {
    return (
      <Empty title="This menu is not available">
        Ask the restaurant, or scan the code there again.
      </Empty>
    );
  }
  if (!menu) {
    if (problem === 'down') {
      // Not "closed": a guest would think that the restaurant is.
      return (
        <ServerDown title="Back in a few minutes" onCheck={() => void reload()}>
          Until then, ask for the menu at the counter or your table.
        </ServerDown>
      );
    }
    return problem ? (
      <NoInternet onRetry={() => void reload()}>
        This phone needs a connection the first time it opens the menu. Check the Wi-Fi or mobile
        data.
      </NoInternet>
    ) : (
      <Loading shape="menu" onRetry={() => void reload()} />
    );
  }
  return (
    <Menu
      code={code}
      table={table}
      menu={menu}
      fresh={fresh}
      inApp={inApp}
      calls={calls}
      takeawayInApp={takeawayInApp}
      savedAt={problem !== undefined ? at : undefined}
      reload={() => void reload()}
    />
  );
}

function Menu({
  code,
  table,
  menu,
  fresh,
  inApp,
  calls,
  takeawayInApp,
  savedAt,
  reload,
}: {
  code: string;
  /** Empty when the order is to take away. */
  table: string;
  menu: PublicMenu;
  fresh: boolean;
  inApp: boolean | undefined;
  calls: boolean;
  takeawayInApp: boolean | undefined;
  savedAt: number | undefined;
  reload: () => void;
}) {
  const [diets, setDiets] = useState<readonly Diet[]>([]);
  const [openId, setOpen] = useState<string>();
  const [lines, setLines] = useState<readonly Line[]>([]);
  const [reviewing, setReviewing] = useState(false);

  const all = menu.categories.flatMap((c) => c.items);
  const present = (Object.keys(DIETS) as Diet[]).filter((d) => all.some((i) => i.diet === d));
  // A diet picked before the menu changed must not hide everything with no way back.
  const chosen = diets.filter((d) => present.includes(d));
  const categories = menu.categories.flatMap((category) => {
    const items = category.items.filter((i) => chosen.length === 0 || chosen.includes(i.diet));
    return items.length === 0 ? [] : [{ ...category, items }];
  });
  useLook(menu.look.theme);
  const picture = (id: string) => `${menuAddress(code)}/photos/${id}`;
  const extraTax = all.filter((i) => !i.taxIncluded).length;
  const mixedTax = extraTax > 0 && extraTax < all.length;
  const open = all.find((i) => i.id === openId);
  const atTable = table !== '';
  const order = priceOrder(menu, lines, atTable);
  // Where this page's order goes. A table waits to hear that QR ordering does not take it.
  const wanted = atTable ? menu.orders.table && inApp === false : menu.orders.takeaway;
  // Takeaway sent in the app is never offered on WhatsApp too, also while its answer is not known.
  const sendsHere = fresh && !atTable && (takeawayInApp === true || unanswered(code));
  const digits = fresh && wanted && !sendsHere ? menu.whatsapp : null;
  const orders = sendsHere || digits !== null;

  const add = (line: Line) => {
    const weighed = findItem(menu, line.itemId)?.unit === 'weight';
    setLines((was) => {
      // Lines that can no longer be ordered do not take up room.
      const room = was.length < MAX_LINES ? was : was.filter((l) => priceLine(menu, l, atTable));
      return withLine(room, line, weighed);
    });
    setOpen(undefined);
  };

  return (
    <div className={cx('flex flex-col gap-4', lines.length > 0 && 'pb-20')}>
      {menu.look.coverId && <LookCover src={picture(menu.look.coverId)} />}
      <div>
        <div className="flex items-center gap-3">
          {menu.look.logoId && <LookLogo src={picture(menu.look.logoId)} />}
          <h1 className="min-w-0 grow break-words text-headline">{menu.restaurant}</h1>
          {calls && <DinerSlot name="menu.table" context={{ code }} />}
        </div>
        {atTable && <p className="break-words text-title">{tableLabel(table)}</p>}
        {atTable && inApp !== undefined && digits === null && (
          <p className="text-on-surface-variant">
            {inApp
              ? 'To order, scan the ordering code at your table or ask your waiter.'
              : 'To order, ask your waiter.'}
          </p>
        )}
        {menu.orders.takeawayInApp && takeawayInApp === false && fresh && !orders && (
          <p className="text-on-surface-variant">To order, ask at the counter.</p>
        )}
      </div>

      {savedAt !== undefined && (
        <div
          role="status"
          className="flex flex-col gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
        >
          <p>This is the menu as it was at {clock.format(savedAt)}. It may have changed.</p>
          <Button look="secondary" onClick={reload}>
            Try again
          </Button>
        </div>
      )}

      {(present.length > 1 || categories.length > 1) && (
        <div className="sticky top-0 z-10 -mx-4 flex flex-col gap-2 border-b border-outline-variant bg-surface px-4 py-2">
          {present.length > 1 && (
            <div role="group" aria-label="Diet" className="flex gap-2 overflow-x-auto p-0.5">
              {present.map((diet) => {
                const on = chosen.includes(diet);
                return (
                  <button
                    key={diet}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setDiets(on ? chosen.filter((d) => d !== diet) : [...chosen, diet])
                    }
                    className={cx(
                      CHIP,
                      on
                        ? 'border-primary bg-primary-container text-on-primary-container'
                        : 'border-outline-variant bg-surface-bright',
                    )}
                  >
                    <DietMark diet={diet} silent />
                    {DIETS[diet].word}
                  </button>
                );
              })}
            </div>
          )}
          {categories.length > 1 && (
            <nav aria-label="Sections" className="flex gap-2 overflow-x-auto p-0.5">
              {categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() =>
                    document.getElementById(`category-${c.id}`)?.scrollIntoView({ block: 'start' })
                  }
                  className={cx(CHIP, 'border-outline-variant bg-surface-bright')}
                >
                  {c.name}
                </button>
              ))}
            </nav>
          )}
        </div>
      )}

      {all.length === 0 && (
        <Empty title="Nothing is on just now">The menu changes through the day.</Empty>
      )}

      {categories.map((category) => (
        <section
          key={category.id}
          id={`category-${category.id}`}
          aria-label={category.name}
          className="flex scroll-mt-32 flex-col gap-2"
        >
          <h2 className="break-words text-title">{category.name}</h2>
          <ul className="divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright">
            {category.items.map((item) => (
              // Rows off the screen are not drawn until scrolled to, so a long menu opens quickly.
              <li
                key={item.id}
                className="[contain-intrinsic-size:auto_5rem] [content-visibility:auto]"
              >
                <button
                  type="button"
                  onClick={() => setOpen(item.id)}
                  className={cx(
                    'flex w-full gap-3 px-3 py-3 text-left -outline-offset-2',
                    item.soldOut && 'text-on-surface-variant',
                  )}
                >
                  <span className="pt-1">
                    <DietMark diet={item.diet} />
                  </span>
                  <span className="min-w-0 grow">
                    <span className="block break-words text-body-lg font-semibold">
                      {item.name}
                    </span>
                    {item.description && (
                      <span className="line-clamp-2 break-words text-on-surface-variant">
                        {item.description}
                      </span>
                    )}
                    {takeawayOnly(item) && (
                      <span className="block text-caption">Takeaway only</span>
                    )}
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-label-lg">{priceText(item)}</span>
                    {mixedTax && !item.taxIncluded && (
                      <span className="block text-caption">+ tax</span>
                    )}
                    {item.soldOut && <span className="block text-label">Sold out</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {all.length > 0 && (
        <p className="text-center text-caption text-on-surface-variant">
          {mixedTax
            ? 'Prices marked + tax do not include it.'
            : extraTax > 0
              ? 'Prices do not include tax. It is added to the bill.'
              : 'Prices include tax.'}
        </p>
      )}

      {lines.length > 0 && orders && (
        <div className="fixed inset-x-0 bottom-0 z-20 mx-auto w-full max-w-lg border-t border-outline-variant bg-surface p-4">
          <Button
            block
            onClick={() => {
              setReviewing(true);
              // Where the order goes may have changed: the sheet closes if the answer says so.
              reload();
            }}
          >
            View order{order.lines.length > 0 && ` · ${money(order.totalPaise)}`}
          </Button>
        </div>
      )}

      {open && (
        <ItemSheet
          key={open.id}
          code={code}
          item={open}
          ordering={orders && canOrder(open, atTable)}
          atTable={atTable}
          full={order.lines.length >= MAX_LINES}
          onAdd={add}
          onClose={() => setOpen(undefined)}
        />
      )}
      {reviewing && orders && (
        <OrderSheet
          menu={menu}
          table={table}
          code={code}
          digits={digits}
          order={order}
          onQuantity={(line, quantity) =>
            setLines((was) =>
              was.flatMap((l) =>
                l.key !== line.key ? [l] : quantity > 0 ? [{ ...l, quantity }] : [],
              ),
            )
          }
          onClear={() => {
            setLines([]);
            setReviewing(false);
          }}
          onClose={() => {
            // What was left out has been said by now.
            setLines(order.lines.map((l) => l.line));
            setReviewing(false);
          }}
        />
      )}
    </div>
  );
}
