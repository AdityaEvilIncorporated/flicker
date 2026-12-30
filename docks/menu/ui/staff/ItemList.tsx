import { Button, Chip, Empty, Field } from '@flicker/ui';
import { ChevronRight, Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { CARD, Header, NotSent, ROW } from './common';
import { basePaise, hrefTo, isCombo, nameKey, outNow, rupees, taxLabel, type Item } from './model';
import type { PageProps } from './page';

const COMBOS = 'combos';
const PAGE = 100;

export function ItemList({ menu, canChange }: PageProps) {
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState('');
  const [shown, setShown] = useState(PAGE);
  const found = menu.items.filter(
    (item) =>
      nameKey(item.name).includes(nameKey(search)) &&
      (chosen === '' || (chosen === COMBOS ? isCombo(item) : item.categoryId === chosen)),
  );
  const chips = [
    { id: '', name: 'All' },
    ...menu.categories,
    ...(menu.items.some(isCombo) ? [{ id: COMBOS, name: 'Combos' }] : []),
  ];
  const href = (item: Item) => hrefTo(`${isCombo(item) ? 'combo' : 'item'}/${item.id}`);
  const all = [
    { rest: 'categories', label: 'Categories' },
    { rest: 'combos', label: 'Combos' },
    { rest: 'hours', label: 'Timed menus' },
    { rest: 'upload', label: 'Upload a file' },
    { rest: 'archive', label: 'Archived' },
  ];
  const links = all.filter((link) => canChange || link.rest !== 'upload');

  return (
    <>
      <Header
        title={`Menu items (${menu.items.length})`}
        action={
          canChange && (
            <a
              href={hrefTo('item/new')}
              className="inline-flex min-h-touch items-center gap-2 rounded bg-primary px-4 text-label-lg text-on-primary"
            >
              <Plus aria-hidden className="size-5" />
              New item
            </a>
          )
        }
      />
      {menu.toCheck !== undefined && (
        <a
          href="#/records/review"
          className="flex min-h-touch items-center gap-3 rounded-md border border-secondary bg-secondary-container px-3 py-2 text-on-secondary-container"
        >
          <span className="grow">
            {menu.toCheck === 1
              ? '1 change made without internet needs a look'
              : `${menu.toCheck} changes made without internet need a look`}
          </span>
          <ChevronRight aria-hidden className="size-5 shrink-0" />
        </a>
      )}
      {menu.items.length === 0 ? (
        <Empty
          title="No items yet"
          action={
            canChange && (
              <a
                href={hrefTo('upload')}
                className="inline-flex min-h-touch items-center justify-center rounded border border-outline text-label-lg"
              >
                Upload a file
              </a>
            )
          }
        >
          Add them one at a time, or upload your menu from Excel.
        </Empty>
      ) : (
        <>
          <Field
            label="Search items"
            type="search"
            prefix={<Search aria-hidden className="size-5" />}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div role="group" aria-label="Category" className="flex gap-2 overflow-x-auto pb-1">
            {chips.map((c) => (
              <Button
                key={c.id}
                look={chosen === c.id ? 'primary' : 'secondary'}
                aria-pressed={chosen === c.id}
                className="shrink-0"
                onClick={() => setChosen(c.id)}
              >
                {c.name}
              </Button>
            ))}
          </div>
          {found.length === 0 ? (
            <p className="text-on-surface-variant">Nothing matches.</p>
          ) : (
            <ul aria-label="Items" className={CARD}>
              {found.slice(0, shown).map((item) => (
                <li key={item.id}>
                  <a href={href(item)} className={ROW}>
                    <span className="min-w-0 grow">
                      <span className="block text-label-lg">{item.name}</span>
                      <span className="block text-caption text-on-surface-variant">
                        {[
                          `${item.prices ? '' : 'from '}${rupees(basePaise(item))}${item.soldBy === 'weight' ? ' a kg' : ''}`,
                          taxLabel(menu.taxes.find((x) => x.id === item.taxId)),
                        ].join(' · ')}
                      </span>
                    </span>
                    {item.held && <Chip status="overdue" label="Check" />}
                    {item.unsent && <NotSent />}
                    {outNow(item, menu.items) ? (
                      <Chip status="overdue" label="Sold out" />
                    ) : (
                      <Chip status="ready" label="In stock" />
                    )}
                  </a>
                </li>
              ))}
            </ul>
          )}
          {found.length > shown && (
            <Button look="secondary" onClick={() => setShown(shown + PAGE)}>
              Show more ({found.length - shown})
            </Button>
          )}
        </>
      )}
      <nav aria-label="More of the menu" className="grid grid-cols-2 gap-2">
        {links.map((link) => (
          <a
            key={link.rest}
            href={hrefTo(link.rest)}
            className="inline-flex min-h-touch items-center justify-center rounded border border-outline bg-surface-bright px-3 text-center text-label-lg"
          >
            {link.label}
          </a>
        ))}
      </nav>
    </>
  );
}
