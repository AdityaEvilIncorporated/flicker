import type { ChosenItem, MenuItem } from '@flicker/schemas';
import { cx, DietMark, DIETS, Empty, type Diet } from '@flicker/ui';
import { useState } from 'react';
import { priceText, taxWord, type Cart, type DinerMenu } from './data';
import { ItemSheet } from './ItemSheet';

const CHIP =
  'inline-flex min-h-touch shrink-0 items-center gap-2 rounded-full border px-4 text-label-lg whitespace-nowrap';

export function MenuView({
  menu,
  cart,
  canAdd,
  add,
}: {
  menu: DinerMenu;
  cart: Cart;
  canAdd: boolean;
  add: (item: ChosenItem) => Promise<string | undefined>;
}) {
  const [diets, setDiets] = useState<readonly Diet[]>([]);
  const [openId, setOpen] = useState<string>();

  const all = menu.categories.flatMap((c) => c.items);
  const present = (Object.keys(DIETS) as Diet[]).filter((d) => all.some((i) => i.diet === d));
  // A diet picked before the menu changed must not hide everything with no way back.
  const chosen = diets.filter((d) => present.includes(d));
  const categories = menu.categories.flatMap((category) => {
    const items = category.items.filter((i) => chosen.length === 0 || chosen.includes(i.diet));
    return items.length === 0 ? [] : [{ ...category, items }];
  });
  const open = all.find((i) => i.itemId === openId);
  const inCart = (item: MenuItem) => cart.items.filter((i) => i.itemId === item.itemId).length;

  if (all.length === 0) {
    return <Empty title="Nothing is on just now">The menu changes through the day.</Empty>;
  }

  return (
    <>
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
                  key={c.categoryId}
                  type="button"
                  onClick={() =>
                    document
                      .getElementById(`category-${c.categoryId}`)
                      ?.scrollIntoView({ block: 'start' })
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

      {categories.map((category) => (
        <section
          key={category.categoryId}
          id={`category-${category.categoryId}`}
          aria-label={category.name}
          className="flex scroll-mt-32 flex-col gap-2"
        >
          <h2 className="break-words text-title">{category.name}</h2>
          <ul className="flex flex-col gap-2">
            {category.items.map((item) => (
              // Rows off the screen are not drawn until scrolled to, so a long menu opens quickly.
              <li
                key={item.itemId}
                className="[contain-intrinsic-size:auto_6rem] [content-visibility:auto]"
              >
                <button
                  type="button"
                  onClick={() => setOpen(item.itemId)}
                  className={cx(
                    'flex w-full items-center gap-3 rounded-md border border-outline-variant bg-surface-bright p-3 text-left',
                    item.soldOut && 'text-on-surface-variant',
                  )}
                >
                  <span className="min-w-0 grow">
                    <span className="flex items-start gap-2">
                      <span className="pt-1">
                        <DietMark diet={item.diet} />
                      </span>
                      <span className="break-words text-body-lg font-semibold">{item.name}</span>
                    </span>
                    {item.description && (
                      <span className="line-clamp-2 break-words text-on-surface-variant">
                        {item.description}
                      </span>
                    )}
                    <span className="block text-label-lg">{priceText(item)}</span>
                  </span>
                  <span
                    className={cx(
                      'shrink-0 rounded border px-3 py-2 text-label-lg',
                      inCart(item) > 0
                        ? 'border-primary-container bg-primary-container text-on-primary-container'
                        : item.soldOut || !canAdd
                          ? 'border-outline-variant'
                          : 'border-primary text-primary',
                    )}
                  >
                    {item.soldOut
                      ? 'Sold out'
                      : inCart(item) > 0
                        ? 'In cart'
                        : canAdd
                          ? 'Add'
                          : 'View'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <p className="text-center text-caption text-on-surface-variant">
        Prices are {taxWord(all.map((i) => i.taxClass))}.
      </p>

      {open && (
        <ItemSheet
          key={open.itemId}
          item={open}
          canAdd={canAdd && !open.soldOut}
          add={add}
          onClose={() => setOpen(undefined)}
        />
      )}
    </>
  );
}
