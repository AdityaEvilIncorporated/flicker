import { useDevice, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Chip, Empty, Field, useToast } from '@flicker/ui';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { CARD, MenuWaiting, OfflineNote, savedText, useCanSave, useMenu, useSave } from './common';
import { nameKey, outNow, type Menu } from './model';

interface Target {
  id: string;
  name: string;
  soldOut: boolean;
  soldOutAt: string | null;
  /** A size or an add-on, listed only when searched for or out. */
  inner: boolean;
  /** Out although not marked itself, so there is no mark to take off. */
  because?: boolean;
}

function targets(menu: Menu): Target[] {
  return menu.items.flatMap((item) => {
    const inner = (id: string, name: string, soldOut: boolean, soldOutAt: string | null) => ({
      id,
      name: `${item.name} · ${name}`,
      soldOut,
      soldOutAt,
      inner: true,
    });
    return [
      {
        id: item.id,
        name: item.name,
        soldOut: outNow(item, menu.items),
        soldOutAt: item.soldOutAt,
        because: !item.soldOut && outNow(item, menu.items),
        inner: false,
      },
      ...item.variants.map((v) => inner(v.id, v.name, v.soldOut, v.soldOutAt)),
      ...item.groups.flatMap((g) =>
        g.choices.map((c) => inner(c.id, c.name, c.soldOut, c.soldOutAt)),
      ),
    ];
  });
}

const at = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));

const PAGE = 100;

export default function SoldOutScreen({ canChange }: ScreenProps) {
  const { menu, error, loadedAt, reload } = useMenu();
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(PAGE);
  const { save, busy } = useSave();
  const toast = useToast();
  const device = useDevice();
  const canSave = useCanSave();
  if (!menu) return <MenuWaiting error={error} reload={reload} />;

  const count = targets(menu).filter((t) => t.soldOut).length;
  const found = targets(menu).filter((t) => nameKey(t.name).includes(nameKey(search)));
  const out = found.filter((t) => t.soldOut);
  const available = found.filter((t) => !t.soldOut && (!t.inner || search.trim() !== ''));
  const locked = !canChange || !canSave;

  async function mark(target: Target, soldOut: boolean) {
    // The later tap counts, so it goes by the server's clock as far as this device knows it.
    const markedAt = new Date((await device?.time()) ?? Date.now()).toISOString();
    const body = { targetId: target.id, soldOut, markedAt };
    const done = await save(
      '/sold-out',
      { method: 'POST', body },
      { local: { kind: 'menu.stock.mark', body: { ...body, name: target.name.slice(0, 120) } } },
    );
    reload();
    if (done) {
      toast(savedText(soldOut ? `${target.name} is sold out` : `${target.name} is back`, done));
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <OfflineNote loadedAt={loadedAt} />
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-title">Sold out</h2>
        {count > 0 && <Chip status="overdue" label={`${count} sold out`} />}
      </div>
      {menu.items.length === 0 ? (
        <Empty title="The menu is empty">Items appear here once they are added.</Empty>
      ) : (
        <>
          <Field
            label="Find an item"
            type="search"
            prefix={<Search aria-hidden className="size-5" />}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {out.length > 0 && (
            <ul aria-label="Sold out now" className={CARD}>
              {out.map((t) => (
                <li key={t.id} className="flex min-h-14 items-center gap-3 px-3 py-2">
                  <span className="min-w-0 grow">
                    <span className="block text-label-lg">{t.name}</span>
                    {t.because && (
                      <span className="block text-caption text-on-surface-variant">
                        A size, a choice or a part of it is out
                      </span>
                    )}
                    {!t.because && t.soldOutAt && (
                      <span className="block text-caption text-on-surface-variant">
                        Marked {at(t.soldOutAt)}
                      </span>
                    )}
                  </span>
                  {!t.because && (
                    <Button
                      disabled={locked || busy}
                      aria-label={`Back in stock: ${t.name}`}
                      onClick={() => void mark(t, false)}
                    >
                      Back in stock
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {available.length > 0 && (
            <section className="flex flex-col gap-2">
              <h3 className="text-label text-on-surface-variant">Available</h3>
              <ul aria-label="Available" className={CARD}>
                {available.slice(0, shown).map((t) => (
                  <li key={t.id} className="flex min-h-14 items-center gap-3 px-3 py-2">
                    <span className="grow">{t.name}</span>
                    <Button
                      look="secondary"
                      disabled={locked || busy}
                      aria-label={`Mark out: ${t.name}`}
                      onClick={() => void mark(t, true)}
                    >
                      Mark out
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {available.length > shown && (
            <Button look="secondary" onClick={() => setShown(shown + PAGE)}>
              Show more ({available.length - shown})
            </Button>
          )}
          {found.length === 0 && <p className="text-on-surface-variant">Nothing matches.</p>}
        </>
      )}
    </div>
  );
}
