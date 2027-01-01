import { useServer } from '@flicker/dock-sdk/ui';
import { Button, Empty, ErrorState, Loading, Sheet, useToast } from '@flicker/ui';
import { useState } from 'react';
import { CARD, Header, NeedsInternet, useOnline, useSave } from './common';
import { hrefTo, MENU_PATH } from './model';
import type { PageProps } from './page';
import { TaxPicker } from './pickers';

interface Archived {
  id: string;
  name: string;
  version: number;
  categoryId: string;
}

export function Archive({ menu, reload, canChange }: PageProps) {
  const list = useServer<{ items: Archived[]; total: number }>(`${MENU_PATH}/archive?limit=200`);
  const { save, busy } = useSave();
  const online = useOnline();
  const toast = useToast();

  /** An item whose tax is gone needs another before it can come back. */
  const [needsTax, setNeedsTax] = useState<Archived>();
  const [taxId, setTaxId] = useState('');

  async function restore(item: Archived, tax?: string) {
    const categoryGone = !menu.categories.some((c) => c.id === item.categoryId);
    const categoryId = categoryGone ? menu.categories[0]?.id : undefined;
    const done = await save(
      `/items/${item.id}/restore`,
      {
        method: 'POST',
        body: {
          version: item.version,
          ...(categoryId ? { categoryId } : {}),
          ...(tax ? { taxId: tax } : {}),
        },
      },
      {
        onRefused: ({ reason }) => {
          if (reason === 'no_tax') setNeedsTax(item);
        },
      },
    );
    if (!done) return;
    setNeedsTax(undefined);
    const moved = menu.categories.find((c) => c.id === categoryId)?.name;
    toast(
      moved
        ? `${item.name} is back, under ${moved}. Its category is gone.`
        : `${item.name} is back on the menu`,
    );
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
              <li key={item.id} className="flex min-h-14 items-center gap-3 px-4">
                <span className="grow">{item.name}</span>
                {canChange && (
                  <Button
                    look="secondary"
                    disabled={busy || !online}
                    onClick={() => void restore(item)}
                  >
                    Bring back
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <NeedsInternet>Bringing an item back needs the internet.</NeedsInternet>
          {list.data.total > list.data.items.length && (
            <p className="text-on-surface-variant">
              The newest {list.data.items.length} of {list.data.total} are shown.
            </p>
          )}
        </>
      )}
      <Sheet
        open={needsTax !== undefined}
        onClose={() => setNeedsTax(undefined)}
        title={`Choose a tax for ${needsTax?.name ?? ''}`}
        actions={
          <Button
            busy={busy}
            disabled={taxId === ''}
            onClick={() => needsTax && void restore(needsTax, taxId)}
          >
            Bring back
          </Button>
        }
      >
        <p>The tax it had is no longer on the menu.</p>
        <TaxPicker taxes={menu.taxes} value={taxId} onChange={setTaxId} reload={reload} />
      </Sheet>
    </>
  );
}
