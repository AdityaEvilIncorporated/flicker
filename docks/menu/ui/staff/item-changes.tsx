/** What the pages of items and combos share: saving, archiving, and showing a change that waits. */
import type { ItemInput } from '../../api/input';
import { itemRecord, putOnto } from '../../records';
import { differences, linesOfItem } from '../differences';
import { refusalText, type useSave } from './common';
import { nameKey, type Item, type Menu } from './model';

/** The server's rules that the screen can check by itself, so that they are said without internet too. */
export const nameTaken = (
  menu: Menu,
  id: string,
  { categoryId, name }: { categoryId: string; name: string },
) =>
  menu.items.some(
    (i) => i.id !== id && i.categoryId === categoryId && nameKey(i.name) === nameKey(name),
  )
    ? refusalText('name_taken')
    : undefined;
export const usedInCombo = (menu: Menu, id: string) =>
  menu.items.some((i) => i.parts.some((p) => p.itemId === id))
    ? refusalText('used_in_combo')
    : undefined;

type Save = ReturnType<typeof useSave>['save'];

const before = (item: Item) => ({ id: item.id, version: item.version, was: itemRecord(item) });

/** `item` is the one it replaces, as the screen has it now. Undefined for a new one. */
export const saveItem = (save: Save, item: Item | undefined, newId: string, record: ItemInput) =>
  item
    ? save(
        `/items/${item.id}`,
        { method: 'PUT', body: { version: item.version, record } },
        {
          local: {
            kind: 'menu.item.edit',
            body: { ...before(item), record },
            guessed: item.guessed,
          },
        },
      )
    : save(
        '/items',
        { method: 'POST', body: { id: newId, record } },
        { local: { kind: 'menu.item.add', body: { record } } },
      );

export const archiveItem = (save: Save, item: Item) =>
  save(
    `/items/${item.id}/archive`,
    { method: 'POST', body: { version: item.version } },
    { local: { kind: 'menu.item.archive', body: before(item), guessed: item.guessed } },
  );

/** Two people changed it without knowing of each other: what is on the menu now, and what waits. */
export function HeldChanges({ item, menu }: { item: Item; menu: Menu }) {
  const names = (id: string) =>
    [...menu.categories, ...menu.taxes, ...menu.items].find((x) => x.id === id)?.name;
  const now = itemRecord(item);
  return (item.held ?? []).map(({ id, was, record }) => {
    const accepted = record && putOnto(now, was, record);
    const lines =
      record === undefined
        ? ['It would be archived']
        : accepted
          ? differences(linesOfItem(now, names), linesOfItem(accepted, names))
          : ['It no longer fits what is on the menu'];
    return (
      <section
        key={id}
        aria-label="A change that waits"
        className="flex flex-col gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
      >
        <p>Two people changed this, one of them without internet. This is not on the menu yet:</p>
        <ul className="list-disc pl-5">
          {(lines.length > 0 ? lines : ['The same as on the menu now']).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <a
          href="#/records/review"
          className="flex min-h-touch items-center justify-center rounded border border-outline bg-surface-bright px-3 text-label-lg text-on-surface"
        >
          Decide
        </a>
      </section>
    );
  });
}
