import { cx, DietMark, DIETS, Empty, FindDish, findsDish, type Diet } from '@flicker/ui';
import { useState } from 'react';
import type { Change } from './CartView';
import { taxWord, type Cart, type DinerMenu } from './data';
import { Dish } from './Dish';
import { ItemSheet } from './ItemSheet';

const CHIP =
  'inline-flex min-h-touch shrink-0 items-center gap-2 rounded px-3 text-label-lg whitespace-nowrap';

export function MenuView({
  menu,
  cart,
  canAdd,
  change,
}: {
  menu: DinerMenu;
  cart: Cart;
  canAdd: boolean;
  change: Change;
}) {
  const [diets, setDiets] = useState<readonly Diet[]>([]);
  const [openId, setOpen] = useState<string>();
  const [text, setText] = useState('');

  const all = menu.categories.flatMap((c) => c.items);
  const present = (Object.keys(DIETS) as Diet[]).filter((d) => all.some((i) => i.diet === d));
  // A diet picked before the menu changed must not hide everything with no way back.
  const chosen = diets.filter((d) => present.includes(d));
  const categories = menu.categories.flatMap((category) => {
    const items = category.items.filter(
      (i) => (chosen.length === 0 || chosen.includes(i.diet)) && findsDish(i, text),
    );
    return items.length === 0 ? [] : [{ ...category, items }];
  });
  const open = all.find((i) => i.itemId === openId);

  if (all.length === 0) {
    return <Empty title="Nothing is on just now">The menu changes through the day.</Empty>;
  }

  return (
    <>
      <FindDish dishes={all.length} text={text} found={categories.length > 0} onText={setText} />
      {(present.length > 1 || categories.length > 1) && (
        <div className="sticky top-0 z-10 -mx-4 flex flex-col gap-1 bg-surface px-4 py-2">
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
                      on ? 'bg-inverse-surface text-inverse-on-surface' : 'bg-surface-high',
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
            <nav aria-label="Sections" className="-mx-3 flex overflow-x-auto p-0.5">
              {categories.map((c) => (
                <button
                  key={c.categoryId}
                  type="button"
                  onClick={() =>
                    document
                      .getElementById(`category-${c.categoryId}`)
                      ?.scrollIntoView({ block: 'start' })
                  }
                  className={CHIP}
                >
                  {c.name}
                </button>
              ))}
            </nav>
          )}
        </div>
      )}

      <p className="text-caption text-on-surface-variant">
        Prices are {taxWord(all.map((i) => i.taxClass))}.
      </p>

      {categories.map((category) => (
        <section
          key={category.categoryId}
          id={`category-${category.categoryId}`}
          aria-label={category.name}
          className="flex scroll-mt-32 flex-col gap-2"
        >
          <h2 className="break-words text-heading">{category.name}</h2>
          <ul className="panel-rows divide-y divide-outline-variant">
            {category.items.map((item) => (
              // Rows off the screen are not drawn until scrolled to, so a long menu opens quickly.
              <li
                key={item.itemId}
                className="[contain-intrinsic-size:auto_6rem] [content-visibility:auto]"
              >
                <Dish
                  item={item}
                  lines={cart.items.filter((i) => i.itemId === item.itemId)}
                  canAdd={canAdd}
                  change={change}
                  onOpen={() => setOpen(item.itemId)}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}

      {open && (
        <ItemSheet
          key={open.itemId}
          item={open}
          canAdd={canAdd && !open.soldOut}
          add={(item) => change('/cart/items', 'POST', { item })}
          onClose={() => setOpen(undefined)}
        />
      )}
    </>
  );
}
