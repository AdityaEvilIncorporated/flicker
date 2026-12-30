import { Button, Field, Sheet, useToast } from '@flicker/ui';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import {
  CARD,
  Header,
  NeedsInternet,
  NotSent,
  refusalText,
  ROW,
  savedText,
  useCanSave,
  useOnline,
  useSave,
  type Local,
} from './common';
import { hrefTo, type Category } from './model';
import type { PageProps } from './page';

export function Categories({ menu, reload, canChange }: PageProps) {
  const [editing, setEditing] = useState<{ category: Category | undefined; name: string }>();
  const { save, busy } = useSave();
  const online = useOnline();
  const canSave = useCanSave();
  const toast = useToast();
  const count = (id: string) => menu.items.filter((i) => i.categoryId === id).length;

  async function send(path: string, method: 'POST' | 'PUT', body: unknown, local?: Local) {
    const done = await save(path, { method, body }, local ? { local } : {});
    reload();
    if (!done) return;
    setEditing(undefined);
    if (done.here) toast(savedText('Saved', done));
  }
  function archive(category: Category | undefined) {
    if (!category) return;
    if (count(category.id) > 0) return toast(refusalText('category_not_empty'), { failed: true });
    const { id, version, name, guessed } = category;
    void send(
      `/categories/${id}/archive`,
      'POST',
      { version },
      {
        kind: 'menu.category.archive',
        body: { id, version, was: { name } },
        guessed,
      },
    );
  }
  function keep({ category, name }: { category: Category | undefined; name: string }) {
    const record = { name: name.trim() };
    if (!category) {
      void send(
        '/categories',
        'POST',
        { id: crypto.randomUUID(), record },
        {
          kind: 'menu.category.add',
          body: { record },
        },
      );
      return;
    }
    const { id, version, guessed } = category;
    void send(
      `/categories/${id}`,
      'PUT',
      { version, record },
      {
        kind: 'menu.category.edit',
        body: { id, version, was: { name: category.name }, record },
        guessed,
      },
    );
  }
  function move(at: number, by: number) {
    const categoryIds = menu.categories.map((c) => c.id);
    const [moved] = categoryIds.splice(at, 1);
    if (!moved) return;
    categoryIds.splice(at + by, 0, moved);
    void send('/category-order', 'PUT', { categoryIds });
  }
  const arrow = 'grid size-touch shrink-0 place-items-center disabled:opacity-30';

  return (
    <>
      <Header back={hrefTo('')} title="Categories" />
      {menu.categories.length > 0 && (
        <ul aria-label="Categories" className={CARD}>
          {menu.categories.map((c, at) => (
            <li key={c.id} className="flex items-center">
              <button
                type="button"
                disabled={!canChange}
                className={ROW}
                onClick={() => setEditing({ category: c, name: c.name })}
              >
                <span className="grow">{c.name}</span>
                {c.unsent && <NotSent />}
                <span className="text-on-surface-variant">{count(c.id)} items</span>
              </button>
              {canChange && (
                <>
                  <button
                    type="button"
                    className={arrow}
                    disabled={busy || !online || at === 0}
                    aria-label={`Move ${c.name} up`}
                    onClick={() => move(at, -1)}
                  >
                    <ArrowUp aria-hidden className="size-5" />
                  </button>
                  <button
                    type="button"
                    className={arrow}
                    disabled={busy || !online || at === menu.categories.length - 1}
                    aria-label={`Move ${c.name} down`}
                    onClick={() => move(at, 1)}
                  >
                    <ArrowDown aria-hidden className="size-5" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {canChange && (
        <Button
          look="secondary"
          block
          disabled={!canSave}
          onClick={() => setEditing({ category: undefined, name: '' })}
        >
          Add category
        </Button>
      )}
      <p className="text-caption text-on-surface-variant">This is the order diners see.</p>
      <NeedsInternet>Changing the order needs the internet.</NeedsInternet>
      <Sheet
        open={editing !== undefined}
        onClose={() => setEditing(undefined)}
        title={editing?.category ? 'Edit category' : 'New category'}
        actions={
          editing && (
            <>
              {editing.category && (
                <Button look="quiet" busy={busy} onClick={() => archive(editing.category)}>
                  Archive
                </Button>
              )}
              <Button
                busy={busy}
                disabled={editing.name.trim() === ''}
                onClick={() => keep(editing)}
              >
                Save category
              </Button>
            </>
          )
        }
      >
        <Field
          label="Category name"
          maxLength={120}
          value={editing?.name ?? ''}
          onChange={(e) => setEditing((now) => now && { ...now, name: e.target.value })}
        />
      </Sheet>
    </>
  );
}
