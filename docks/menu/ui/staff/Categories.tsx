import { Button, Field, Sheet } from '@flicker/ui';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { CARD, Header, ROW, useSave } from './common';
import { hrefTo, type Category } from './model';
import type { PageProps } from './page';

export function Categories({ menu, reload, canChange }: PageProps) {
  const [editing, setEditing] = useState<{ category: Category | undefined; name: string }>();
  const { save, busy } = useSave();
  const count = (id: string) => menu.items.filter((i) => i.categoryId === id).length;

  async function send(path: string, method: 'POST' | 'PUT', body: unknown) {
    const done = await save(path, { method, body });
    reload();
    if (done) setEditing(undefined);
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
                <span className="text-on-surface-variant">{count(c.id)} items</span>
              </button>
              {canChange && (
                <>
                  <button
                    type="button"
                    className={arrow}
                    disabled={busy || at === 0}
                    aria-label={`Move ${c.name} up`}
                    onClick={() => move(at, -1)}
                  >
                    <ArrowUp aria-hidden className="size-5" />
                  </button>
                  <button
                    type="button"
                    className={arrow}
                    disabled={busy || at === menu.categories.length - 1}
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
          onClick={() => setEditing({ category: undefined, name: '' })}
        >
          Add category
        </Button>
      )}
      <p className="text-caption text-on-surface-variant">This is the order diners see.</p>
      <Sheet
        open={editing !== undefined}
        onClose={() => setEditing(undefined)}
        title={editing?.category ? 'Edit category' : 'New category'}
        actions={
          editing && (
            <>
              {editing.category && (
                <Button
                  look="quiet"
                  busy={busy}
                  onClick={() =>
                    void send(`/categories/${editing.category?.id}/archive`, 'POST', {
                      version: editing.category?.version,
                    })
                  }
                >
                  Archive
                </Button>
              )}
              <Button
                busy={busy}
                disabled={editing.name.trim() === ''}
                onClick={() => {
                  const record = { name: editing.name.trim() };
                  if (editing.category)
                    void send(`/categories/${editing.category.id}`, 'PUT', {
                      version: editing.category.version,
                      record,
                    });
                  else void send('/categories', 'POST', { id: crypto.randomUUID(), record });
                }}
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
