import { useServer } from '@flicker/dock-sdk/ui';
import { Button, Empty, ErrorState, Loading, useToast } from '@flicker/ui';
import { CARD, Header, useSave } from './common';
import { hrefTo, MENU_PATH } from './model';
import type { PageProps } from './page';

interface Archived {
  id: string;
  name: string;
  version: number;
  categoryId: string;
}

export function Archive({ menu, reload, canChange }: PageProps) {
  const list = useServer<{ items: Archived[]; total: number }>(`${MENU_PATH}/archive?limit=200`);
  const { save, busy } = useSave();
  const toast = useToast();

  async function restore(item: Archived) {
    const categoryGone = !menu.categories.some((c) => c.id === item.categoryId);
    const categoryId = categoryGone ? menu.categories[0]?.id : undefined;
    const done = await save(`/items/${item.id}/restore`, {
      method: 'POST',
      body: { version: item.version, ...(categoryId ? { categoryId } : {}) },
    });
    if (!done) return;
    toast(`${item.name} is back on the menu`);
    list.reload();
    reload();
  }

  return (
    <>
      <Header back={hrefTo('')} title="Archived items" />
      {!list.data ? (
        list.error ? (
          <ErrorState
            title="Could not load"
            action={<Button onClick={() => list.reload()}>Try again</Button>}
          >
            {list.error.message}
          </ErrorState>
        ) : (
          <Loading />
        )
      ) : list.data.items.length === 0 ? (
        <Empty title="Nothing archived" />
      ) : (
        <>
          <ul aria-label="Archived items" className={CARD}>
            {list.data.items.map((item) => (
              <li key={item.id} className="flex min-h-14 items-center gap-3 px-3">
                <span className="grow">{item.name}</span>
                {canChange && (
                  <Button look="secondary" disabled={busy} onClick={() => void restore(item)}>
                    Bring back
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {list.data.total > list.data.items.length && (
            <p className="text-on-surface-variant">
              The newest {list.data.items.length} of {list.data.total} are shown.
            </p>
          )}
        </>
      )}
    </>
  );
}
