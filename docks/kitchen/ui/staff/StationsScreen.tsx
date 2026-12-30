import { useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Field, Select, Sheet, Toggle } from '@flicker/ui';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { BOARD, ConnectionNote, Header, SlipWarning, Waiting } from './common';
import { useSave } from './data';
import { KITCHEN_PATH, outputs, type SlipsReach, type Station } from './model';

interface Entry {
  id: string;
  name: string;
  stationId: string | null;
}
interface Routing {
  menu: string;
  categories: (Entry & { items: Entry[] })[];
}

const CARD =
  'divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright';

/** How each station hears of its orders, and what it makes. */
export default function StationsScreen({ canChange }: ScreenProps) {
  const stations = useServer<{ stations: Station[]; slips?: SlipsReach }>(
    `${KITCHEN_PATH}/stations`,
    { live: true },
  );
  const routing = useServer<Routing>(`${KITCHEN_PATH}/routing`, { live: true });
  const [editing, setEditing] = useState<Station | 'new'>();
  const online = useOnline();
  const reload = () => {
    stations.reload({ background: true });
    routing.reload({ background: true });
  };
  const { save, busy } = useSave(reload);
  const found = stations.data?.stations;
  if (!found) return <Waiting error={stations.error} reload={() => stations.reload()} />;
  const locked = !canChange || !online || stations.error !== undefined;
  const main = found.find((s) => s.main) as Station;

  const route = (kind: 'item' | 'category', targetId: string, stationId: string) =>
    void save(
      '/routing',
      { routes: [{ kind, targetId, stationId: stationId || null }] },
      { method: 'PUT' },
    );
  const choices = (fallback: string, from: readonly Station[] = found) => [
    { value: '', label: fallback },
    ...from.map((s) => ({ value: s.id, label: s.name })),
  ];
  // For a category the main station is the default, so it is not listed a second time.
  const others = found.filter((s) => !s.main);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3 wrap-anywhere">
      <Header back={BOARD} title="Kitchen stations" />
      <ConnectionNote looking error={stations.error} />
      <SlipWarning stations={found} slips={stations.data?.slips} />
      <ul aria-label="Stations" className={CARD}>
        {found.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              disabled={locked}
              onClick={() => setEditing(s)}
              className="flex min-h-16 w-full items-center gap-3 px-3 py-2 text-left"
            >
              <span className="min-w-0 grow">
                <span className="block text-title">{s.name}</span>
                <span className="block text-on-surface-variant">
                  {outputs(s)} · late after {s.targetMinutes} min
                </span>
              </span>
              <ChevronRight aria-hidden className="size-5 shrink-0 text-on-surface-variant" />
            </button>
          </li>
        ))}
      </ul>
      <Button look="secondary" disabled={locked} onClick={() => setEditing('new')}>
        Add station
      </Button>

      {found.length > 1 && routing.data && (
        <section className="flex flex-col gap-2">
          <h3 className="text-title">What each station makes</h3>
          {routing.data.menu !== 'on' ? (
            <p className="text-on-surface-variant">
              Menu is off. Choose the station on each ticket you type.
            </p>
          ) : routing.data.categories.length === 0 ? (
            <p className="text-on-surface-variant">The menu has no items yet.</p>
          ) : (
            <ul className={CARD}>
              {routing.data.categories.map((c) => (
                <li key={c.id} className="flex flex-col gap-2 p-3">
                  <Select
                    label={c.name}
                    value={c.stationId === main.id ? '' : (c.stationId ?? '')}
                    disabled={locked || busy}
                    options={choices(main.name, others)}
                    onChange={(v) => route('category', c.id, v)}
                  />
                  <details>
                    <summary className="flex min-h-touch items-center text-label-lg text-primary">
                      Items made somewhere else
                    </summary>
                    <div className="flex flex-col gap-2 pt-2">
                      {c.items.map((i) => (
                        <Select
                          key={i.id}
                          label={i.name}
                          value={i.stationId ?? ''}
                          disabled={locked || busy}
                          options={choices('With its category')}
                          onChange={(v) => route('item', i.id, v)}
                        />
                      ))}
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {editing && (
        <Editor
          station={editing === 'new' ? undefined : editing}
          busy={busy}
          locked={locked}
          save={save}
          onClose={() => setEditing(undefined)}
        />
      )}
    </div>
  );
}

function Editor({
  station,
  busy,
  locked,
  save,
  onClose,
}: {
  station: Station | undefined;
  busy: boolean;
  locked: boolean;
  save: ReturnType<typeof useSave>['save'];
  onClose: () => void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  // What the boxes were filled from: only what the person changes is sent.
  const [from] = useState({
    name: station?.name ?? '',
    targetMinutes: String(station?.targetMinutes ?? 15),
    screen: station?.screen ?? true,
    slip: station?.slip ?? false,
    spoken: station?.spoken ?? false,
  });
  const [draft, setDraft] = useState(from);
  const [removing, setRemoving] = useState(false);
  const set = (part: Partial<typeof from>) => setDraft({ ...draft, ...part });
  const none = !draft.screen && !draft.slip && !draft.spoken;

  async function submit() {
    const record = {
      name: draft.name.trim(),
      targetMinutes: Number(draft.targetMinutes),
      screen: draft.screen,
      slip: draft.slip,
      spoken: draft.spoken,
    };
    let ok: unknown = true;
    if (!station) ok = await save('/stations', { id, ...record });
    else {
      const changed = Object.fromEntries(
        Object.entries(record).filter(
          ([key]) => draft[key as keyof typeof from] !== from[key as keyof typeof from],
        ),
      );
      if (Object.keys(changed).length > 0)
        ok = await save(`/stations/${station.id}`, changed, { method: 'PATCH' });
    }
    if (ok) onClose();
  }

  return (
    <>
      <Sheet open={!removing} onClose={onClose} title={station ? station.name : 'New station'}>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!none) void submit();
          }}
        >
          <Field
            label="Name"
            value={draft.name}
            required
            maxLength={80}
            onChange={(e) => set({ name: e.target.value })}
          />
          <Field
            label="Late after (minutes)"
            type="number"
            inputMode="numeric"
            min={1}
            max={240}
            required
            value={draft.targetMinutes}
            onChange={(e) => set({ targetMinutes: e.target.value })}
          />
          <p className="text-label">How orders reach this station</p>
          <Toggle
            label="Screen"
            hint="Tickets on the kitchen board"
            checked={draft.screen}
            onChange={(screen) => set({ screen })}
          />
          <Toggle
            label="Printed slip"
            hint="Needs a printer for the kitchen"
            checked={draft.slip}
            onChange={(slip) => set({ slip })}
          />
          <Toggle
            label="Told by waiter"
            hint="Said aloud or handwritten, then ticked off"
            checked={draft.spoken}
            onChange={(spoken) => set({ spoken })}
          />
          {none && (
            <p role="alert" className="text-error">
              Turn on at least one.
            </p>
          )}
          <Button type="submit" busy={busy} disabled={locked || none}>
            Save station
          </Button>
          {station && !station.main && (
            <Button look="danger" disabled={locked} onClick={() => setRemoving(true)}>
              Remove station
            </Button>
          )}
        </form>
      </Sheet>
      {station && (
        <Dialog
          open={removing}
          onClose={() => setRemoving(false)}
          title={`Remove ${station.name}?`}
          actions={
            <>
              <Button look="secondary" onClick={() => setRemoving(false)}>
                Keep it
              </Button>
              <Button
                look="danger"
                busy={busy}
                onClick={() =>
                  void save(`/stations/${station.id}/archive`).then((ok) =>
                    ok ? onClose() : setRemoving(false),
                  )
                }
              >
                Remove
              </Button>
            </>
          }
        >
          <p>What it made goes to the main station from now on.</p>
        </Dialog>
      )}
    </>
  );
}
