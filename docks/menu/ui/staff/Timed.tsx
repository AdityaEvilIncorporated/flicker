import { Button, Checkbox, Chip, Empty, ErrorState, Field, Sheet, useToast } from '@flicker/ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import {
  CARD,
  Confirm,
  Header,
  NotSent,
  OpenRow,
  ROW,
  savedText,
  Stale,
  useCanSave,
  useSave,
} from './common';
import { same, timedRecord } from '../../records';
import { clock, hrefTo, isOnAt, nameKey, type TimedMenu } from './model';
import type { PageProps } from './page';

/** Monday first. The number is the day as the server counts it, from Sunday. */
const DAYS = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun'],
] as const;

export function TimedMenus({ menu, canChange }: PageProps) {
  const now = new Date();
  return (
    <>
      <Header
        back={hrefTo('')}
        title="Timed menus"
        action={
          canChange && (
            <a
              href={hrefTo('hour/new')}
              className="inline-flex min-h-touch items-center gap-2 rounded bg-primary px-4 text-label-lg text-on-primary"
            >
              <Plus aria-hidden className="size-5" />
              New
            </a>
          )
        }
      />
      <p className="text-on-surface-variant">
        Items in a timed menu can be ordered only at its times.
      </p>
      {menu.timedMenus.length === 0 ? (
        <Empty title="No timed menus">Every item can be ordered at any time.</Empty>
      ) : (
        <ul aria-label="Timed menus" className={CARD}>
          {menu.timedMenus.map((t) => (
            <li key={t.id}>
              <a href={hrefTo(`hour/${t.id}`)} className={ROW}>
                <span className="min-w-0 grow">
                  <span className="block text-label-lg">{t.name}</span>
                  <span className="block text-caption text-on-surface-variant">
                    {clock(t.fromMinute)} to {clock(t.toMinute)} ·{' '}
                    {t.itemIds.length === 1 ? '1 item' : `${t.itemIds.length} items`}
                  </span>
                </span>
                {t.unsent && <NotSent />}
                {isOnAt(t, now) ? (
                  <Chip status="ready" label="On now" />
                ) : (
                  <Chip status="paid" label="Off now" />
                )}
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function TimedEditor(props: PageProps & { id: string }) {
  const timed = props.menu.timedMenus.find((t) => t.id === props.id);
  const [round, setRound] = useState(0);
  if (props.id !== 'new' && !timed) {
    return (
      <>
        <Header back={hrefTo('hours')} title="Timed menu" />
        <ErrorState title="Not found">It may have been removed.</ErrorState>
      </>
    );
  }
  return <Editor key={round} {...props} latest={timed} onFresh={() => setRound(round + 1)} />;
}

const minuteOf = (text: string) => {
  const [h, m] = text.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

const before = (t: TimedMenu) => ({ id: t.id, version: t.version, was: timedRecord(t) });

function Editor({
  menu,
  reload,
  canChange,
  latest,
  onFresh,
}: PageProps & { latest: TimedMenu | undefined; onFresh: () => void }) {
  const [timed] = useState(latest);
  const stale =
    timed !== undefined && latest !== undefined && !same(timedRecord(latest), timedRecord(timed));
  const [name, setName] = useState(timed?.name ?? '');
  const [from, setFrom] = useState(timed ? clock(timed.fromMinute) : '07:00');
  const [to, setTo] = useState(timed ? clock(timed.toMinute) : '11:00');
  const [days, setDays] = useState<number[]>(timed?.days ?? [0, 1, 2, 3, 4, 5, 6]);
  const [itemIds, setItemIds] = useState<string[]>(timed?.itemIds ?? []);
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState('');
  const [asking, setAsking] = useState(false);
  const [newId] = useState(() => crypto.randomUUID());
  const { save, busy } = useSave();
  const toast = useToast();
  const canSave = useCanSave();
  const locked = !canChange;

  async function submit() {
    const fromMinute = minuteOf(from);
    // Midnight as an end is the end of the day.
    const toMinute = minuteOf(to) || 1440;
    const problem =
      name.trim() === ''
        ? 'Add a name.'
        : from === '' || to === ''
          ? 'Set both times.'
          : fromMinute === toMinute
            ? 'It starts and ends at the same time.'
            : days.length === 0
              ? 'Choose at least one day.'
              : undefined;
    if (problem) return toast(problem, { failed: true });
    const record = { name: name.trim(), fromMinute, toMinute, days, itemIds };
    const done = latest
      ? await save(
          `/timed-menus/${latest.id}`,
          { method: 'PUT', body: { version: latest.version, record } },
          {
            local: {
              kind: 'menu.timed.edit',
              body: { ...before(latest), record },
              guessed: latest.guessed,
            },
          },
        )
      : await save(
          '/timed-menus',
          { method: 'POST', body: { id: newId, record } },
          { local: { kind: 'menu.timed.add', body: { record } } },
        );
    reload();
    if (!done) return;
    toast(savedText('Timed menu saved', done));
    window.location.hash = hrefTo('hours');
  }

  async function remove() {
    if (!latest) return;
    const done = await save(
      `/timed-menus/${latest.id}/archive`,
      { method: 'POST', body: { version: latest.version } },
      {
        local: { kind: 'menu.timed.archive', body: before(latest), guessed: latest.guessed },
      },
    );
    setAsking(false);
    if (!done) return;
    reload();
    toast(savedText('Timed menu removed', done));
    window.location.hash = hrefTo('hours');
  }

  const found = menu.items.filter((i) => nameKey(i.name).includes(nameKey(search)));
  return (
    <>
      <Header back={hrefTo('hours')} title={timed ? 'Edit timed menu' : 'New timed menu'} />
      {stale && <Stale onShow={onFresh} />}
      <Field
        label="Name"
        value={name}
        maxLength={120}
        disabled={locked}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="grid grid-cols-2 gap-2">
        <Field
          label="From"
          type="time"
          value={from}
          disabled={locked}
          onChange={(e) => setFrom(e.target.value)}
        />
        <Field
          label="To"
          type="time"
          value={to}
          disabled={locked}
          onChange={(e) => setTo(e.target.value)}
        />
      </div>
      <div role="group" aria-label="Days" className="grid grid-cols-4 gap-2 sm:grid-cols-7">
        {DAYS.map(([day, label]) => {
          const on = days.includes(day);
          return (
            <Button
              key={day}
              look={on ? 'primary' : 'secondary'}
              aria-pressed={on}
              disabled={locked}
              className="px-1"
              onClick={() => setDays(on ? days.filter((d) => d !== day) : [...days, day])}
            >
              {label}
            </Button>
          );
        })}
      </div>
      <div className={CARD}>
        <OpenRow label="Items" value={itemIds.length} onClick={() => setPicking(true)} />
      </div>
      {!locked && (
        <>
          <Button block busy={busy} disabled={stale || !canSave} onClick={() => void submit()}>
            Save
          </Button>
          {timed && (
            <Button block look="quiet" disabled={stale || !canSave} onClick={() => setAsking(true)}>
              Remove timed menu
            </Button>
          )}
        </>
      )}
      <Sheet
        open={picking}
        onClose={() => setPicking(false)}
        title="Items"
        actions={<Button onClick={() => setPicking(false)}>Done</Button>}
      >
        <Field
          label="Search items"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="flex flex-col">
          {found.map((i) => (
            <Checkbox
              key={i.id}
              label={i.name}
              disabled={locked}
              checked={itemIds.includes(i.id)}
              onChange={(on) =>
                setItemIds((now) => (on ? [...now, i.id] : now.filter((x) => x !== i.id)))
              }
            />
          ))}
        </div>
      </Sheet>
      <Confirm
        open={asking}
        title="Remove this timed menu?"
        action="Remove"
        busy={busy}
        onClose={() => setAsking(false)}
        onYes={() => void remove()}
      >
        Its items can then be ordered at any time, unless another timed menu has them.
      </Confirm>
    </>
  );
}
