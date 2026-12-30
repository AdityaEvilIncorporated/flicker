import { callServer } from '@flicker/dock-sdk/ui';
import { gstRatesOn } from '@flicker/money';
import {
  checkRows,
  FIELD_LABEL,
  FIELDS,
  guessMapping,
  rowsFromTable,
  SAMPLE_SHEET,
  type CheckedRow,
  type DraftRow,
  type Mapping,
  type MenuField,
} from '@flicker/menu-import/rows';
import { Button, Checkbox, Field, Select, Sheet, Table, Tabs, useToast } from '@flicker/ui';
import { CircleAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import { CARD, Header, NeedsInternet, problemText, useOnline, useSave } from './common';
import {
  hrefTo,
  MENU_PATH,
  rupees,
  todayInIndia,
  type Diet,
  type Menu,
  type PriceSet,
} from './model';
import type { PageProps } from './page';
import { itemKey, leftOutOf, toImportRows } from './upload-rows';

/** The same limit as the server's. */
const MAX_BYTES = 2 * 1024 * 1024;
const MAIN: readonly MenuField[] = ['category', 'item', 'price', 'gst_rate', 'veg'];

type TableRow = Parameters<typeof rowsFromTable>[0][number];

interface Line {
  itemId: string;
  variantId: string | null;
  category: string;
  item: string;
  variant: string;
}
interface Preview {
  revision: string | null;
  problems: { line: number; problem: string }[];
  added: (Line & { now: PriceSet })[];
  changed: (Line & { was: PriceSet; now: PriceSet })[];
  replaced: (Line & { was: PriceSet })[];
  addons: {
    itemId: string;
    item: string;
    group: string;
    name: string;
    wasPaise: number | null;
    nowPaise: number;
  }[];
  unchanged: number;
  notInFile: (Line & PriceSet)[];
}

const PROBLEMS: Record<string, string> = {
  repeated: 'The same item and size is there twice.',
  rows_disagree: 'Rows of this item do not agree on veg, GST or an add-on price.',
  needs_size: 'This item has sizes. Name the size on this row.',
  no_diet: 'Veg or non-veg is not said.',
  no_tax: 'GST is not said.',
  unclear_tax: 'Two taxes on your menu have this rate. Set the tax on the item itself.',
  paid_addon_by_weight: 'An item sold by weight cannot have add-ons that cost extra.',
  two_on_menu: 'Two items on the menu have this name.',
  is_combo: 'This is a combo. Change it under Combos.',
  used_in_combo: 'It is part of a combo, so it cannot be sold by weight.',
  too_many_sizes_or_addons: 'Too many sizes or add-ons.',
};

interface Choices {
  diet: Diet | null;
  /** GST rate chosen for new items that have none, by line. */
  gstFor: Map<number, number>;
  /** Lines the person leaves out because the server cannot take them. */
  dropped: Set<number>;
}

type Step =
  | { name: 'pick' }
  | { name: 'columns'; file: string; table: TableRow[]; mapping: Mapping }
  | { name: 'rows'; file: string; rows: DraftRow[] }
  | { name: 'changes'; file: string; rows: DraftRow[]; preview: Preview; choices: Choices }
  | { name: 'done'; added: number; changed: number; archived: number };

/**
 * The file reader's checks, without its note that it filled in a GST rate: the screen does not send
 * that guess, so an empty cell changes nothing.
 */
const check = (rows: DraftRow[]) =>
  checkRows(rows, { date: todayInIndia() }).map((row) =>
    row.gst_rate.trim() === ''
      ? { ...row, issues: row.issues.filter((i) => i.field !== 'gst_rate') }
      : row,
  );
const bad = (row: CheckedRow) => row.entry === null;

const sample = `data:text/csv;charset=utf-8,${encodeURIComponent(
  SAMPLE_SHEET.map((r) =>
    r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(','),
  ).join('\n'),
)}`;

export function Upload({ menu, reload, canChange }: PageProps) {
  const [step, setStep] = useState<Step>({ name: 'pick' });
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  if (!canChange) {
    return (
      <>
        <Header back={hrefTo('')} title="Upload a file" />
        <p>Nothing can be uploaded while Menu takes no changes.</p>
      </>
    );
  }

  async function read(file: File) {
    if (file.size > MAX_BYTES)
      return toast('The file is too large. Upload at most 2 MB.', {
        failed: true,
        about: 'menu file',
      });
    setBusy(true);
    try {
      const { rows } = await callServer<{ rows: TableRow[] }>(`${MENU_PATH}/import/read`, {
        method: 'POST',
        body: new Blob([file], { type: 'application/octet-stream' }),
      });
      if (rows.length < 2)
        return toast('The file has headings but no items.', { failed: true, about: 'menu file' });
      toast.worked('menu file');
      setStep({
        name: 'columns',
        file: file.name,
        table: rows,
        mapping: guessMapping(rows[0]?.cells ?? []),
      });
    } catch (error) {
      toast(problemText(error), { failed: true, about: 'menu file' });
    } finally {
      setBusy(false);
    }
  }

  async function compare(file: string, rows: DraftRow[], choices: Choices) {
    const checked = check(rows);
    const kept = checked.filter((r) => !bad(r) && !choices.dropped.has(r.line));
    if (kept.length === 0)
      return toast('No row can be uploaded yet. Fix one first.', {
        failed: true,
        about: 'menu file',
      });
    setBusy(true);
    try {
      const preview = await callServer<Preview>(`${MENU_PATH}/import/preview`, {
        method: 'POST',
        body: {
          rows: toImportRows(kept, choices.gstFor),
          defaults: { taxId: null, diet: choices.diet },
          leftOut: leftOutOf(checked.filter((r) => bad(r) || choices.dropped.has(r.line))),
        },
      });
      toast.worked('menu file');
      setStep({ name: 'changes', file, rows, preview, choices });
    } catch (error) {
      toast(problemText(error), { failed: true, about: 'menu file' });
    } finally {
      setBusy(false);
    }
  }

  if (step.name === 'pick') return <Pick busy={busy} onFile={(f) => void read(f)} />;
  if (step.name === 'columns') {
    return (
      <Columns
        {...step}
        onMap={(mapping) => setStep({ ...step, mapping })}
        onBack={() => setStep({ name: 'pick' })}
        onNext={() => {
          const rows = rowsFromTable(step.table, step.mapping);
          setStep({
            name: 'rows',
            file: step.file,
            rows:
              step.mapping.category === null ? rows.map((r) => ({ ...r, category: 'Menu' })) : rows,
          });
        }}
      />
    );
  }
  if (step.name === 'rows') {
    return (
      <Rows
        file={step.file}
        rows={step.rows}
        busy={busy}
        onEdit={(rows) => setStep({ ...step, rows })}
        onBack={() => setStep({ name: 'pick' })}
        onNext={() =>
          void compare(step.file, step.rows, { diet: null, gstFor: new Map(), dropped: new Set() })
        }
      />
    );
  }
  if (step.name === 'changes') {
    return (
      <Changes
        menu={menu}
        rows={step.rows}
        preview={step.preview}
        choices={step.choices}
        busy={busy}
        onChoose={(choices) => void compare(step.file, step.rows, choices)}
        onBack={() => setStep({ name: 'rows', file: step.file, rows: step.rows })}
        onStale={() => {
          reload();
          void compare(step.file, step.rows, step.choices);
        }}
        onDone={(answer) => {
          reload();
          setStep({ name: 'done', ...answer });
        }}
      />
    );
  }
  return (
    <>
      <Header title="Menu updated" />
      <p>
        {step.added} added, {step.changed} changed, {step.archived} archived.
      </p>
      <a
        href={hrefTo('')}
        className="inline-flex min-h-touch items-center justify-center rounded bg-primary text-label-lg text-on-primary"
      >
        See the menu
      </a>
    </>
  );
}

function Pick({ busy, onFile }: { busy: boolean; onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const online = useOnline();
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <Header back={hrefTo('')} title="Upload a file" />
      <p>An Excel (.xlsx) or CSV file with one item on each row, and headings on the first row.</p>
      <Button block busy={busy} disabled={!online} onClick={() => input.current?.click()}>
        Choose file
      </Button>
      <NeedsInternet>Uploading needs the internet.</NeedsInternet>
      <input
        ref={input}
        type="file"
        accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        aria-label="Menu file"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onFile(file);
        }}
      />
      <a
        href={sample}
        download="menu-sample.csv"
        className="inline-flex min-h-touch items-center justify-center text-label-lg text-primary underline"
      >
        Download a sample file
      </a>
    </div>
  );
}

function Columns({
  file,
  table,
  mapping,
  onMap,
  onBack,
  onNext,
}: {
  file: string;
  table: TableRow[];
  mapping: Mapping;
  onMap: (mapping: Mapping) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const [more, setMore] = useState(false);
  const header = table[0]?.cells ?? [];
  const options = [
    { value: '', label: 'Not in the file' },
    ...header.map((name, i) => ({ value: String(i), label: name || `Column ${i + 1}` })),
  ];
  const fields = FIELDS.filter((f) => more || MAIN.includes(f) || mapping[f] !== null);
  const ready = mapping.item !== null && (mapping.price !== null || mapping.price_per_kg !== null);
  const rows = table.slice(1, 6);

  return (
    <>
      <Header title="Match the columns" />
      <p className="text-on-surface-variant">
        {file} · {table.length - 1} rows
      </p>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          {fields.map((field) => (
            <Select
              key={field}
              label={`${FIELD_LABEL[field]}${field === 'item' || field === 'price' ? ' (needed)' : ''}`}
              value={mapping[field] === null ? '' : String(mapping[field])}
              options={options}
              onChange={(v) => onMap({ ...mapping, [field]: v === '' ? null : Number(v) })}
            />
          ))}
          {!more && (
            <Button look="quiet" onClick={() => setMore(true)}>
              More columns
            </Button>
          )}
          {mapping.category === null && (
            <p className="text-on-surface-variant">
              Without a category column, all go under “Menu”.
            </p>
          )}
        </div>
        <section className="flex min-w-0 flex-col gap-2">
          <h3 className="text-title">First {rows.length} rows</h3>
          <Table
            caption="The first rows of the file"
            rowKey={(r) => String(r.line)}
            rows={rows}
            columns={header.map((name, i) => ({
              id: String(i),
              head: name || `Column ${i + 1}`,
              cell: (r: TableRow) => r.cells[i] ?? '',
            }))}
          />
        </section>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button look="secondary" onClick={onBack}>
          Another file
        </Button>
        <Button disabled={!ready} onClick={onNext}>
          Check the rows
        </Button>
      </div>
    </>
  );
}

const PAGE = 100;

function Rows({
  file,
  rows,
  busy,
  onEdit,
  onBack,
  onNext,
}: {
  file: string;
  rows: DraftRow[];
  busy: boolean;
  onEdit: (rows: DraftRow[]) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const [editing, setEditing] = useState<DraftRow>();
  const [shown, setShown] = useState(PAGE);
  const checked = check(rows);
  const wrong = checked.filter(bad);
  const ready = checked.length - wrong.length;
  // Mistakes first, then what is worth a look.
  const rank = (r: CheckedRow) => (bad(r) ? 0 : r.issues.length > 0 ? 1 : 2);
  const sorted = [...checked].sort((a, b) => rank(a) - rank(b) || a.line - b.line);
  const figure = (label: string, value: number, alert = false) => (
    <div
      className={`rounded-md border p-3 ${alert ? 'border-error bg-error-container text-on-error-container' : 'border-outline-variant bg-surface-bright'}`}
    >
      <p className="text-caption">{label}</p>
      <p className="text-heading tabular-nums">{value}</p>
    </div>
  );

  return (
    <>
      <Header title={file} />
      <div className="grid grid-cols-3 gap-2">
        {figure('Rows', checked.length)}
        {figure('Ready', ready)}
        {figure('To fix', wrong.length, wrong.length > 0)}
      </div>
      <ul aria-label="Rows" className={CARD}>
        {sorted.slice(0, shown).map((row) => (
          <li key={row.line}>
            <button
              type="button"
              onClick={() => setEditing(rows.find((r) => r.line === row.line))}
              className={`grid w-full grid-cols-[3rem_1fr_auto] items-center gap-x-3 px-3 py-2 text-left lg:grid-cols-[3rem_2fr_1fr_6rem_4rem_3fr] ${bad(row) ? 'bg-error-container text-on-error-container' : ''}`}
            >
              <span className="text-caption tabular-nums">{row.line}</span>
              <span className="min-w-0 truncate">
                {[row.item || 'No name', row.variant].filter(Boolean).join(' · ')}
              </span>
              <span className="hidden truncate lg:block">{row.category}</span>
              <span className="text-right tabular-nums">
                {row.price || row.price_per_kg || 'No price'}
              </span>
              <span className="hidden text-right lg:block">{row.gst_rate}</span>
              <span className="col-start-2 col-end-4 flex items-start gap-1 text-caption lg:col-auto">
                {row.issues.length > 0 ? (
                  <>
                    <CircleAlert aria-hidden className="size-4 shrink-0" />
                    {row.issues.map((i) => i.text).join(' ')}
                  </>
                ) : (
                  <span className="hidden lg:block">Ready</span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {sorted.length > shown && (
        <Button look="secondary" onClick={() => setShown(shown + PAGE)}>
          Show more ({sorted.length - shown})
        </Button>
      )}
      {wrong.length > 0 && (
        <p>
          Tap a row to fix it. {wrong.length === 1 ? '1 row' : `${wrong.length} rows`} will be left
          out if not fixed.
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button look="secondary" onClick={onBack}>
          Another file
        </Button>
        <Button busy={busy} disabled={ready === 0} onClick={onNext}>
          Check what will change
        </Button>
      </div>
      {editing && (
        <RowSheet
          row={editing}
          onClose={() => setEditing(undefined)}
          onRemove={() => {
            onEdit(rows.filter((r) => r.line !== editing.line));
            setEditing(undefined);
          }}
          onSave={(row) => {
            onEdit(rows.map((r) => (r.line === row.line ? row : r)));
            setEditing(undefined);
          }}
        />
      )}
    </>
  );
}

function RowSheet({
  row,
  onClose,
  onRemove,
  onSave,
}: {
  row: DraftRow;
  onClose: () => void;
  onRemove: () => void;
  onSave: (row: DraftRow) => void;
}) {
  const [now, setNow] = useState(row);
  const issues = row.note ? [row.note.text] : [];
  const fields = FIELDS.filter((f) => MAIN.includes(f) || f === 'variant' || row[f] !== '');
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Row ${row.line}`}
      actions={
        <>
          <Button look="quiet" onClick={onRemove}>
            Remove row
          </Button>
          <Button
            onClick={() => {
              // What was wrong with how the file was split no longer holds once it is retyped.
              const next = { ...now };
              delete next.note;
              onSave(next);
            }}
          >
            Keep
          </Button>
        </>
      }
    >
      {issues.map((text) => (
        <p key={text}>{text}</p>
      ))}
      {fields.map((f) => (
        <Field
          key={f}
          label={FIELD_LABEL[f]}
          value={now[f]}
          onChange={(e) => setNow({ ...now, [f]: e.target.value })}
        />
      ))}
    </Sheet>
  );
}

function Changes({
  menu,
  rows,
  preview,
  choices,
  busy,
  onChoose,
  onBack,
  onStale,
  onDone,
}: {
  menu: Menu;
  rows: DraftRow[];
  preview: Preview;
  choices: Choices;
  busy: boolean;
  onChoose: (choices: Choices) => void;
  onBack: () => void;
  onStale: () => void;
  onDone: (answer: { added: number; changed: number; archived: number }) => void;
}) {
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [archive, setArchive] = useState<ReadonlySet<string>>(new Set());
  const [importId] = useState(() => crypto.randomUUID());
  const { save, busy: saving } = useSave();

  const { problems } = preview;
  if (problems.length > 0) {
    return (
      <Problems
        rows={rows}
        problems={problems}
        choices={choices}
        busy={busy}
        onChoose={onChoose}
        onBack={onBack}
      />
    );
  }

  const categoryOf = (itemId: string) =>
    menu.categories.find((c) => c.id === menu.items.find((i) => i.id === itemId)?.categoryId)
      ?.name ?? '';
  const withAddons = preview.addons.filter(
    (a) =>
      !preview.added.some((x) => x.itemId === a.itemId) &&
      !preview.changed.some((x) => x.itemId === a.itemId),
  );
  const kept = check(rows).filter(
    (r) => !bad(r) && !choices.dropped.has(r.line) && !skipped.has(itemKey(r.category, r.item)),
  );
  const toggle = (key: string, on: boolean) =>
    setSkipped((now) => {
      const next = new Set(now);
      if (on) next.delete(key);
      else next.add(key);
      return next;
    });
  const tick = (category: string, item: string, label: string, hint: string, id: string) => (
    <li key={id} className="px-3">
      <Checkbox
        label={label}
        hint={hint}
        checked={!skipped.has(itemKey(category, item))}
        onChange={(on) => toggle(itemKey(category, item), on)}
      />
    </li>
  );
  const named = (l: Line) => [l.item, l.variant].filter(Boolean).join(' · ');
  const prices = (p: PriceSet) =>
    [
      rupees(p.pricePaise),
      p.parcelPaise === null ? '' : `parcel ${rupees(p.parcelPaise)}`,
      p.deliveryPaise === null ? '' : `delivery ${rupees(p.deliveryPaise)}`,
    ]
      .filter(Boolean)
      .join(', ');
  const none = <p className="text-on-surface-variant">None.</p>;

  // A comparison made again may no longer list something that was ticked: that tick is dropped.
  const ticked = [...archive].filter((id) =>
    preview.notInFile.some((l) => (l.variantId ?? l.itemId) === id),
  );

  async function apply() {
    const done = await save<{ added: number; changed: number; archived: number }>(
      '/import',
      {
        method: 'POST',
        body: {
          id: importId,
          rows: toImportRows(kept, choices.gstFor),
          defaults: { taxId: null, diet: choices.diet },
          revision: preview.revision,
          archive: ticked,
        },
      },
      // The menu has moved on: look again at it as it is now. A lost answer is not this: the same
      // request sent again is saved once.
      { onRefused: onStale },
    );
    if (done?.answer) onDone(done.answer);
  }

  const nothing =
    preview.added.length +
      preview.changed.length +
      preview.addons.length +
      preview.replaced.length ===
      0 && ticked.length === 0;

  return (
    <>
      <Header title="Check what will change" />
      <p className="text-on-surface-variant">{preview.unchanged} rows are the same as now.</p>
      <Tabs
        label="Changes"
        tabs={[
          {
            id: 'new',
            label: `New (${preview.added.length})`,
            content:
              preview.added.length === 0 ? (
                none
              ) : (
                <ul className={CARD}>
                  {preview.added.map((l, i) =>
                    tick(
                      l.category,
                      l.item,
                      named(l),
                      `${l.category} · ${prices(l.now)}`,
                      `${l.itemId}-${i}`,
                    ),
                  )}
                </ul>
              ),
          },
          {
            id: 'changed',
            label: `Changed (${preview.changed.length + withAddons.length})`,
            content:
              preview.changed.length + preview.addons.length + preview.replaced.length === 0 ? (
                none
              ) : (
                <div className="flex flex-col gap-3">
                  <ul className={CARD}>
                    {preview.changed.map((l, i) =>
                      tick(
                        l.category,
                        l.item,
                        named(l),
                        prices(l.was) === prices(l.now)
                          ? `${prices(l.now)}, other details change`
                          : `${prices(l.was)} becomes ${prices(l.now)}`,
                        `${l.itemId}-${i}`,
                      ),
                    )}
                    {withAddons.map((a) =>
                      tick(
                        categoryOf(a.itemId),
                        a.item,
                        a.item,
                        `${a.group}: ${a.name} ${a.wasPaise === null ? 'is new at' : `${rupees(a.wasPaise)} becomes`} ${rupees(a.nowPaise)}`,
                        `${a.itemId}-${a.group}-${a.name}`,
                      ),
                    )}
                  </ul>
                  {preview.replaced.length > 0 && (
                    <section>
                      <h3 className="text-title">One price goes away</h3>
                      <p className="text-on-surface-variant">
                        The file gives these items sizes instead.
                      </p>
                      <ul className="list-disc pl-5">
                        {preview.replaced.map((l) => (
                          <li key={l.itemId}>
                            {l.item}: {prices(l.was)}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {preview.addons.length > 0 && (
                    <section>
                      <h3 className="text-title">Add-ons</h3>
                      <ul className="list-disc pl-5">
                        {preview.addons.map((a) => (
                          <li key={`${a.itemId}-${a.group}-${a.name}`}>
                            {a.item}, {a.group}: {a.name}{' '}
                            {a.wasPaise === null ? 'new at' : `${rupees(a.wasPaise)} becomes`}{' '}
                            {rupees(a.nowPaise)}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                </div>
              ),
          },
          {
            id: 'gone',
            label: `Not in file (${preview.notInFile.length})`,
            content:
              preview.notInFile.length === 0 ? (
                none
              ) : (
                <div className="flex flex-col gap-2">
                  <p>These stay on the menu. Tick the ones to archive.</p>
                  <ul className={CARD}>
                    {preview.notInFile.map((l) => {
                      const id = l.variantId ?? l.itemId;
                      return (
                        <li key={id} className="px-3">
                          <Checkbox
                            label={named(l)}
                            hint={`${l.category} · ${prices(l)}`}
                            checked={archive.has(id)}
                            onChange={(on) =>
                              setArchive((now) => {
                                const next = new Set(now);
                                if (on) next.add(id);
                                else next.delete(id);
                                return next;
                              })
                            }
                          />
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ),
          },
        ]}
      />
      {nothing && <p>The file changes nothing.</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button look="secondary" onClick={onBack}>
          Back to the rows
        </Button>
        <Button
          busy={saving || busy}
          disabled={nothing || kept.length === 0}
          onClick={() => void apply()}
        >
          Apply changes
        </Button>
      </div>
    </>
  );
}

/** What the server cannot take as it is: answered here, fixed in the rows, or left out. */
function Problems({
  rows,
  problems,
  choices,
  busy,
  onChoose,
  onBack,
}: {
  rows: DraftRow[];
  problems: Preview['problems'];
  choices: Choices;
  busy: boolean;
  onChoose: (choices: Choices) => void;
  onBack: () => void;
}) {
  const of = (kind: string) => problems.filter((p) => p.problem === kind).map((p) => p.line);
  const noDiet = of('no_diet');
  const noTax = of('no_tax');
  const [diet, setDiet] = useState<Diet | ''>('');
  const [rate, setRate] = useState('');
  const others = problems.filter((p) => p.problem !== 'no_diet' && p.problem !== 'no_tax');
  const name = (line: number) => {
    const row = rows.find((r) => r.line === line);
    return [row?.item, row?.variant].filter(Boolean).join(' · ');
  };
  const ready = (noDiet.length === 0 || diet !== '') && (noTax.length === 0 || rate !== '');

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <Header title="A few answers needed" />
      {noDiet.length > 0 && (
        <Select
          label={`Veg or non-veg for ${noDiet.length} new rows that do not say`}
          value={diet}
          onChange={setDiet}
          options={[
            { value: '', label: 'Choose' },
            { value: 'veg', label: 'All veg' },
            { value: 'egg', label: 'All with egg' },
            { value: 'non_veg', label: 'All non-veg' },
          ]}
        />
      )}
      {noTax.length > 0 && (
        <Select
          label={`GST for ${noTax.length} new rows that do not say`}
          value={rate}
          onChange={setRate}
          options={[
            { value: '', label: 'Choose' },
            ...gstRatesOn(todayInIndia()).map((p) => ({ value: String(p), label: `${p}%` })),
          ]}
        />
      )}
      {(noDiet.length > 0 || noTax.length > 0) && (
        <Button
          busy={busy}
          disabled={!ready}
          onClick={() =>
            onChoose({
              ...choices,
              diet: diet || choices.diet,
              gstFor: new Map([
                ...choices.gstFor,
                ...noTax.map((line) => [line, Number(rate)] as const),
              ]),
            })
          }
        >
          Continue
        </Button>
      )}
      {others.length > 0 && (
        <>
          <ul aria-label="Rows that cannot be uploaded" className={CARD}>
            {others.map((p) => (
              <li key={`${p.line}-${p.problem}`} className="px-3 py-2">
                <span className="block text-label-lg">
                  Row {p.line}: {name(p.line)}
                </span>
                <span className="block text-caption">{PROBLEMS[p.problem] ?? p.problem}</span>
              </li>
            ))}
          </ul>
          <Button
            look="secondary"
            busy={busy}
            onClick={() =>
              onChoose({
                ...choices,
                dropped: new Set([...choices.dropped, ...others.map((p) => p.line)]),
              })
            }
          >
            Leave these rows out
          </Button>
        </>
      )}
      <Button look="quiet" onClick={onBack}>
        Back to the rows
      </Button>
    </div>
  );
}
