import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, cx, Dialog, Field, Select, Sheet, useToast } from '@flicker/ui';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { FloorWaiting, Header, Notes, SectionHead, useFloor, useOnline, useSave } from './common';
import {
  bySection,
  FLOOR_HREF,
  layoutKey,
  move,
  newNames,
  type Floor,
  type Section,
  type Shape,
  type Table,
} from './model';

const SHAPES = [
  { value: 'square', label: 'Square' },
  { value: 'round', label: 'Round' },
  { value: 'long', label: 'Long' },
] as const;

const SHAPE_LOOK: Record<Shape, string> = {
  square: 'rounded-md',
  round: 'rounded-full',
  long: 'rounded-sm',
};

export default function PlanScreen({ canChange }: ScreenProps) {
  const { floor, error, reload } = useFloor();
  const online = useOnline();
  if (!floor) return <FloorWaiting error={error} reload={reload} />;
  const locked = !canChange || !online;
  return (
    <div className="flex flex-col gap-3">
      <Notes floor={floor} error={error} />
      {floor.tables.length === 0 && floor.sections.length === 0 ? (
        <Setup locked={locked} reload={() => reload()} />
      ) : (
        <Editor floor={floor} locked={locked} reload={() => reload()} />
      )}
    </div>
  );
}

interface Zone {
  key: number;
  name: string;
  prefix: string;
  count: number;
}

/** The first tables, made in one step. */
function Setup({ locked, reload }: { locked: boolean; reload: () => void }) {
  // Kept until saved, so that trying again cannot add them twice.
  const [ids] = useState(() => new Map<string, string>());
  const idOf = (key: string) => ids.get(key) ?? ids.set(key, crypto.randomUUID()).get(key) ?? '';
  const [zones, setZones] = useState<Zone[]>([
    { key: 1, name: 'Main hall', prefix: 'T', count: 8 },
  ]);
  const { save, busy } = useSave(reload);
  const total = zones.reduce((n, z) => n + z.count, 0);
  const change = (key: number, value: Partial<Zone>) =>
    setZones(zones.map((z) => (z.key === key ? { ...z, ...value } : z)));
  // One section after another, so that two with one letter go on from each other.
  const names = zones.reduce<string[][]>(
    (all, z) => [...all, newNames(z.prefix, z.count, all.flat())],
    [],
  );
  const ready = total > 0 && total <= 200 && zones.every((z) => z.name.trim() !== '');

  const send = () =>
    void save({
      path: '/tables',
      withId: true,
      body: {
        sections: zones.map((z) => ({ id: idOf(`s${z.key}`), name: z.name.trim() })),
        tables: zones.flatMap((z, i) =>
          (names[i] ?? []).map((name, n) => ({
            id: idOf(`t${z.key}.${n}`),
            name,
            sectionId: idOf(`s${z.key}`),
            seats: 4,
          })),
        ),
      },
    });

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <Header back={FLOOR_HREF} title="Set up your tables" />
      <p className="text-on-surface-variant">
        Each part of the room has its own tables. Names and seats can be changed afterwards.
      </p>
      {zones.map((z, i) => (
        <fieldset
          key={z.key}
          className="flex flex-col gap-2 rounded-md border border-outline-variant bg-surface-bright p-3"
        >
          <legend className="sr-only">{z.name}</legend>
          <div className="grid grid-cols-[1fr_5rem] gap-2">
            <Field
              label="Section"
              value={z.name}
              maxLength={40}
              onChange={(e) => change(z.key, { name: e.target.value })}
            />
            <Field
              label="Letter"
              value={z.prefix}
              maxLength={4}
              onChange={(e) => change(z.key, { prefix: e.target.value })}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-on-surface-variant">
              {z.count === 0 ? 'No tables' : `${names[i]?.[0]} to ${names[i]?.at(-1)}`}
            </p>
            <div className="flex items-center gap-2">
              <Button
                look="secondary"
                aria-label={`One table fewer in ${z.name}`}
                disabled={z.count === 0}
                onClick={() => change(z.key, { count: z.count - 1 })}
              >
                <Minus aria-hidden className="size-5" />
              </Button>
              <output className="w-8 text-center text-title">{z.count}</output>
              <Button
                look="secondary"
                aria-label={`One table more in ${z.name}`}
                disabled={total >= 200}
                onClick={() => change(z.key, { count: z.count + 1 })}
              >
                <Plus aria-hidden className="size-5" />
              </Button>
            </div>
          </div>
        </fieldset>
      ))}
      <Button
        look="quiet"
        icon={<Plus aria-hidden className="size-5" />}
        onClick={() => {
          const key = Math.max(...zones.map((z) => z.key)) + 1;
          setZones([...zones, { key, name: `Section ${key}`, prefix: `S${key}-`, count: 4 }]);
        }}
      >
        Add a section
      </Button>
      <Button block busy={busy} disabled={locked || !ready} onClick={send}>
        Save {total} tables
      </Button>
    </div>
  );
}

/** What the server compares with, to refuse if the floor is no longer this. */
const asSeen = (floor: Floor) => ({
  sectionIds: floor.sections.map((s) => s.id),
  tables: floor.tables.map(({ id, sectionId }) => ({ id, sectionId })),
});

interface Draft {
  from: ReturnType<typeof asSeen>;
  sections: Section[];
  tables: Table[];
}

function Editor({ floor, locked, reload }: { floor: Floor; locked: boolean; reload: () => void }) {
  const { save, busy } = useSave(reload);
  const toast = useToast();
  // The order being arranged. Until it is saved, the floor stays as it was.
  const [draft, setDraft] = useState<Draft>();
  const [editing, setEditing] = useState<Table>();
  const [adding, setAdding] = useState(false);
  const [section, setSection] = useState<Section | 'new'>();
  const [dragged, setDragged] = useState<string>();
  const sections = draft?.sections ?? floor.sections;
  const tables = draft?.tables ?? floor.tables;
  // The floor already is what was arranged, also when the answer to saving it was lost.
  if (draft && layoutKey(floor) === layoutKey({ ...floor, ...draft })) setDraft(undefined);
  const stale = draft !== undefined && JSON.stringify(draft.from) !== JSON.stringify(asSeen(floor));

  const arrange = (next: Partial<Draft>) =>
    setDraft({ from: draft?.from ?? asSeen(floor), sections, tables, ...next });

  /** Puts one table where another is, within the same section. */
  const place = (id: string, over: string) => {
    const from = tables.findIndex((t) => t.id === id);
    const to = tables.findIndex((t) => t.id === over);
    if (from < 0 || to < 0 || tables[from]?.sectionId !== tables[to]?.sectionId) return;
    arrange({ tables: move(tables, from, to) });
  };

  async function saveLayout() {
    const done = await save({
      path: '/layout',
      method: 'PUT',
      body: {
        from: draft?.from,
        sectionIds: sections.map((s) => s.id),
        tables: tables.map(({ id, sectionId, plan }) => ({ id, sectionId, plan })),
      },
    });
    if (done) {
      setDraft(undefined);
      toast('Layout saved');
    }
  }

  const view = { ...floor, sections, tables };
  const groups = bySection(view);
  const empty = sections.filter((s) => !tables.some((t) => t.sectionId === s.id));

  return (
    <>
      <Header back={FLOOR_HREF} title="Floor plan">
        <Button
          look="secondary"
          icon={<Plus aria-hidden className="size-5" />}
          disabled={locked || draft !== undefined}
          onClick={() => setSection('new')}
        >
          Add section
        </Button>
        <Button
          icon={<Plus aria-hidden className="size-5" />}
          disabled={locked || draft !== undefined}
          onClick={() => setAdding(true)}
        >
          Add table
        </Button>
      </Header>
      <p className="text-on-surface-variant">
        {tables.length} tables, {tables.reduce((n, t) => n + t.seats, 0)} seats. Drag a table, or
        use its arrows.
      </p>
      {stale && (
        <div role="alert" className="flex flex-col gap-2 rounded-md bg-secondary-container p-3">
          <p>Someone else changed the floor. Your new order is not saved.</p>
          <Button look="secondary" onClick={() => setDraft(undefined)}>
            Show the new floor
          </Button>
        </div>
      )}
      {[...groups, ...empty.map((s) => ({ id: s.id, name: s.name, tables: [] as Table[] }))].map(
        (group) => {
          const at = sections.findIndex((s) => s.id === group.id);
          const own = sections[at];
          return (
            <section key={group.id ?? 'none'} className="flex flex-col gap-2">
              <SectionHead title={group.name}>
                {own && (
                  <>
                    <Button
                      look="quiet"
                      aria-label={`Move ${own.name} up`}
                      disabled={locked || at === 0}
                      onClick={() => arrange({ sections: move(sections, at, at - 1) })}
                    >
                      <ArrowUp aria-hidden className="size-5" />
                    </Button>
                    <Button
                      look="quiet"
                      aria-label={`Move ${own.name} down`}
                      disabled={locked || at === sections.length - 1}
                      onClick={() => arrange({ sections: move(sections, at, at + 1) })}
                    >
                      <ArrowDown aria-hidden className="size-5" />
                    </Button>
                    <Button
                      look="quiet"
                      disabled={locked || draft !== undefined}
                      aria-label={`Rename ${own.name}`}
                      onClick={() => setSection(own)}
                    >
                      Rename
                    </Button>
                  </>
                )}
              </SectionHead>
              {group.tables.length === 0 && (
                <p className="text-on-surface-variant">No tables here.</p>
              )}
              <ul
                aria-label={group.name}
                className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
              >
                {group.tables.map((t, i) => (
                  <li
                    key={t.id}
                    draggable={!locked}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', t.id);
                      setDragged(t.id);
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragged) place(dragged, t.id);
                      setDragged(undefined);
                    }}
                    className={cx(
                      'flex flex-col items-center border border-outline-variant bg-surface-bright p-1',
                      SHAPE_LOOK[t.shape],
                    )}
                  >
                    <button
                      type="button"
                      disabled={locked || draft !== undefined}
                      onClick={() => setEditing(t)}
                      className="flex min-h-14 w-full flex-col items-center justify-center"
                    >
                      <span className="sr-only">Edit </span>
                      <span className="max-w-full truncate text-title">{t.name}</span>
                      <span className="text-caption text-on-surface-variant">{t.seats} seats</span>
                    </button>
                    <span className="flex">
                      {([-1, 1] as const).map((step) => {
                        const next = group.tables[i + step];
                        const Icon = step < 0 ? ArrowLeft : ArrowRight;
                        return (
                          <button
                            key={step}
                            type="button"
                            disabled={locked || !next}
                            aria-label={`Move ${t.name} ${step < 0 ? 'earlier' : 'later'}`}
                            onClick={() => next && place(t.id, next.id)}
                            className="grid size-touch place-items-center disabled:opacity-30"
                          >
                            <Icon aria-hidden className="size-5" />
                          </button>
                        );
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          );
        },
      )}
      {draft && (
        <div className="flex gap-2">
          <Button look="secondary" onClick={() => setDraft(undefined)}>
            Undo
          </Button>
          <Button block busy={busy} disabled={locked || stale} onClick={() => void saveLayout()}>
            Save layout
          </Button>
        </div>
      )}
      {editing && (
        <EditTable
          key={editing.id}
          table={editing}
          floor={floor}
          locked={locked}
          reload={reload}
          onClose={() => setEditing(undefined)}
        />
      )}
      {adding && <AddTable floor={floor} reload={reload} onClose={() => setAdding(false)} />}
      {section && (
        <EditSection
          section={section === 'new' ? undefined : section}
          newest={floor.sections.find((s) => section !== 'new' && s.id === section.id)}
          reload={reload}
          onClose={() => setSection(undefined)}
        />
      )}
    </>
  );
}

function TableFields({
  floor,
  value,
  onChange,
}: {
  floor: Floor;
  value: { name: string; seats: string; shape: Shape; sectionId: string };
  onChange: (value: { name: string; seats: string; shape: Shape; sectionId: string }) => void;
}) {
  return (
    <>
      <Field
        label="Table name"
        value={value.name}
        maxLength={40}
        onChange={(e) => onChange({ ...value, name: e.target.value })}
      />
      <Field
        label="Seats"
        inputMode="numeric"
        value={value.seats}
        onChange={(e) => onChange({ ...value, seats: e.target.value.replace(/\D/g, '') })}
      />
      <Select
        label="Shape"
        value={value.shape}
        options={SHAPES}
        onChange={(shape) => onChange({ ...value, shape })}
      />
      <Select
        label="Section"
        value={value.sectionId}
        options={[
          ...floor.sections.map((s) => ({ value: s.id, label: s.name })),
          { value: '', label: 'No section' },
        ]}
        onChange={(sectionId) => onChange({ ...value, sectionId })}
      />
    </>
  );
}

const validTable = (v: { name: string; seats: string }) =>
  v.name.trim() !== '' && Number(v.seats) >= 1 && Number(v.seats) <= 200;

/** `table` is as it was when opened, so its version refuses to undo a change made meanwhile. */
function EditTable({
  table,
  floor,
  locked,
  reload,
  onClose,
}: {
  table: Table;
  floor: Floor;
  locked: boolean;
  reload: () => void;
  onClose: () => void;
}) {
  const [opened, setOpened] = useState(table);
  const fill = (t: Table) => ({
    name: t.name,
    seats: String(t.seats),
    shape: t.shape,
    sectionId: t.sectionId ?? '',
  });
  const [value, setValue] = useState(() => fill(table));
  const [archiving, setArchiving] = useState(false);
  const { save, busy } = useSave(reload);
  const newest = floor.tables.find((t) => t.id === table.id);
  const stale = !newest || newest.version !== opened.version;

  async function send() {
    const done = await save({
      path: `/tables/${opened.id}`,
      method: 'PUT',
      body: {
        version: opened.version,
        name: value.name.trim(),
        seats: Number(value.seats),
        shape: value.shape,
        sectionId: value.sectionId || null,
      },
    });
    if (done) onClose();
  }

  async function archive() {
    const done = await save({
      path: `/tables/${opened.id}/archive`,
      body: { version: opened.version },
    });
    setArchiving(false);
    if (done) onClose();
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={`Table ${opened.name}`}
      actions={
        <>
          <Button look="secondary" disabled={locked || stale} onClick={() => setArchiving(true)}>
            Archive table
          </Button>
          <Button
            busy={busy}
            disabled={locked || stale || !validTable(value)}
            onClick={() => void send()}
          >
            Save table
          </Button>
        </>
      }
    >
      {stale && (
        <div role="alert" className="flex flex-col gap-2 rounded-md bg-secondary-container p-3">
          <p>Someone else changed this table. What you typed here is not saved.</p>
          {newest && (
            <Button
              look="secondary"
              onClick={() => {
                setOpened(newest);
                setValue(fill(newest));
              }}
            >
              Show the new values
            </Button>
          )}
        </div>
      )}
      <TableFields floor={floor} value={value} onChange={setValue} />
      <Dialog
        open={archiving}
        onClose={() => setArchiving(false)}
        title={`Archive ${opened.name}?`}
        actions={
          <>
            <Button look="secondary" onClick={() => setArchiving(false)}>
              Keep it
            </Button>
            <Button look="danger" busy={busy} onClick={() => void archive()}>
              Archive
            </Button>
          </>
        }
      >
        <p>It leaves the floor, and its printed code stops working.</p>
      </Dialog>
    </Sheet>
  );
}

function AddTable({
  floor,
  reload,
  onClose,
}: {
  floor: Floor;
  reload: () => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(() => ({
    name:
      newNames(
        'T',
        1,
        floor.tables.map((t) => t.name),
      )[0] ?? '',
    seats: '4',
    shape: 'square' as Shape,
    sectionId: floor.sections[0]?.id ?? '',
  }));
  const [tableId] = useState(() => crypto.randomUUID());
  const { save, busy } = useSave(reload);

  async function send() {
    const done = await save({
      path: '/tables',
      withId: true,
      body: {
        tables: [
          {
            id: tableId,
            name: value.name.trim(),
            seats: Number(value.seats),
            shape: value.shape,
            sectionId: value.sectionId || null,
          },
        ],
      },
    });
    if (done) onClose();
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="New table"
      actions={
        <Button block busy={busy} disabled={!validTable(value)} onClick={() => void send()}>
          Add table
        </Button>
      }
    >
      <TableFields floor={floor} value={value} onChange={setValue} />
    </Sheet>
  );
}

function EditSection({
  section: given,
  newest,
  reload,
  onClose,
}: {
  /** Missing for a new one. As it was when opened. */
  section: Section | undefined;
  /** As it is now. */
  newest: Section | undefined;
  reload: () => void;
  onClose: () => void;
}) {
  const [section, setOpened] = useState(given);
  const [name, setName] = useState(given?.name ?? '');
  const stale = section !== undefined && newest?.version !== section.version;
  const [sectionId] = useState(() => crypto.randomUUID());
  const { save, busy } = useSave(reload);

  async function send() {
    const done = await save(
      section
        ? {
            path: `/sections/${section.id}`,
            method: 'PUT',
            body: { version: section.version, name: name.trim() },
          }
        : {
            path: '/tables',
            withId: true,
            body: { sections: [{ id: sectionId, name: name.trim() }], tables: [] },
          },
    );
    if (done) onClose();
  }

  async function archive() {
    if (!section) return;
    const done = await save({
      path: `/sections/${section.id}/archive`,
      body: { version: section.version },
    });
    if (done) onClose();
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={section ? section.name : 'New section'}
      actions={
        <>
          {section && (
            <Button look="secondary" busy={busy} disabled={stale} onClick={() => void archive()}>
              Remove section
            </Button>
          )}
          <Button busy={busy} disabled={stale || name.trim() === ''} onClick={() => void send()}>
            Save section
          </Button>
        </>
      }
    >
      {stale && (
        <div role="alert" className="flex flex-col gap-2 rounded-md bg-secondary-container p-3">
          <p>Someone else changed this section. What you typed here is not saved.</p>
          {newest && (
            <Button
              look="secondary"
              onClick={() => {
                setOpened(newest);
                setName(newest.name);
              }}
            >
              Show the new values
            </Button>
          )}
        </div>
      )}
      <Field
        label="Section name"
        value={name}
        maxLength={40}
        onChange={(e) => setName(e.target.value)}
      />
    </Sheet>
  );
}
