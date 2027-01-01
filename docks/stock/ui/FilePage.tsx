import { callServer, leaveTo, ServerError, useOnline } from '@flicker/dock-sdk/ui';
import { Button, PageHeader, Select, useToast } from '@flicker/ui';
import { useId, useState } from 'react';
import { MOST_ITEMS, readAmount, unitText, UNITS, type Unit } from '../rules';
import {
  Foot,
  Hint,
  LIST,
  NeedsInternet,
  PAGE,
  post,
  Problem,
  problemText,
  useRecordId,
  useWork,
} from './common';
import {
  isLeftOut,
  problemsOf,
  readStockFile,
  type Cells,
  type FileRow,
  type Problem as RowProblem,
} from './file';
import { LIST_HREF, nameKey, STOCK_PATH, type Item } from './model';

const MOST_BYTES = 2 * 1024 * 1024;
const SAMPLE = `data:text/csv;charset=utf-8,${encodeURIComponent(
  'Item,Unit,In stock,Low level\nBasmati rice,kg,25,10\nMilk,L,12,5\nEggs,pcs,60,30\n',
)}`;

const WORDS: Readonly<Record<RowProblem, string>> = {
  there: 'On your list already, left out',
  twice: 'Twice in this file, left out',
  no_unit: 'Choose a unit',
  amount: 'The amount is no number',
  low: 'The low level is no number',
};
const many = (count: number) => `${count} ${count === 1 ? 'item' : 'items'}`;

export function FilePage({ items, reload }: { items: readonly Item[]; reload: () => void }) {
  const [rows, setRows] = useState<readonly FileRow[]>();
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const input = useId();

  const open = (file: File | undefined) =>
    run(
      async () => {
        if (!file) return;
        setRows(undefined);
        setProblem(undefined);
        if (file.size > MOST_BYTES) return setProblem('The file is too large. Use at most 2 MB.');
        const read = await callServer<{ rows: Cells[] }>(`${STOCK_PATH}/file/read`, {
          method: 'POST',
          body: new Blob([file], { type: 'application/octet-stream' }),
        });
        const found = readStockFile(read.rows, () => crypto.randomUUID());
        if (!found || found.length === 0) {
          return setProblem(
            'No items were found. The first row needs headings, such as Item, Unit and In stock.',
          );
        }
        if (found.length > MOST_ITEMS) {
          return setProblem(`The file has too many rows. Use at most ${MOST_ITEMS} at a time.`);
        }
        setRows(found);
      },
      (error) => {
        const body = error instanceof ServerError ? error.body : undefined;
        const message = (body as { refusal?: { message?: string } } | undefined)?.refusal?.message;
        setProblem(message ?? problemText(error));
      },
    );

  const problems = problemsOf(rows ?? [], new Set(items.map((one) => nameKey(one.name))));
  const ready = rows?.filter((one) => !problems.has(one.id)) ?? [];
  const wrong = [...problems.values()].filter((one) => !isLeftOut(one)).length;
  const change = (id: string, to: Partial<FileRow>) =>
    setRows(rows?.map((one) => (one.id === id ? { ...one, ...to } : one)));

  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = {
          items: ready.flatMap(({ id, name, unit, amount, low }) =>
            unit === undefined
              ? []
              : [
                  {
                    ...{ id, name, unit },
                    amount: amount === '' ? null : readAmount(amount, unit),
                    low: low === '' ? null : readAmount(low, unit),
                  },
                ],
          ),
        };
        await post('/file', recordId(body), body);
        reload();
        toast(`${many(ready.length)} added`);
        leaveTo(LIST_HREF);
      },
      (error) => setProblem(problemText(error)),
    );

  return (
    <div className={PAGE}>
      <PageHeader title="Add items from a file" back={LIST_HREF} />
      <Hint>
        An Excel or CSV file with one item in each row: its name, unit, how much is there and when
        it is low. You see it here before it is saved.{' '}
        <a href={SAMPLE} download="stock-sample.csv" className="text-primary underline">
          Get a sample file
        </a>
      </Hint>
      <Problem text={problem} />
      <NeedsInternet />
      {online && (
        <div>
          <input
            id={input}
            type="file"
            accept=".csv,.xlsx,text/csv"
            className="peer sr-only"
            onChange={(e) => {
              void open(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <label
            htmlFor={input}
            className="inline-flex min-h-touch cursor-pointer items-center rounded bg-surface-high px-5 text-label-lg peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary"
          >
            {rows ? 'Choose another file' : 'Choose file'}
          </label>
        </div>
      )}
      {rows && (
        <>
          <p role="status" className="text-title">
            {many(ready.length)} ready{wrong > 0 && `, ${wrong} to correct`}
          </p>
          <ul aria-label="Items in the file" className={LIST}>
            {rows.map((row) => (
              <Row
                key={row.id}
                row={row}
                problem={problems.get(row.id)}
                onChange={(to) => change(row.id, to)}
              />
            ))}
          </ul>
          <Foot>
            <Button
              block
              busy={busy}
              disabled={wrong > 0 || ready.length === 0 || !online}
              onClick={() => void save()}
            >
              {wrong > 0 ? `Correct ${many(wrong)}` : `Add ${many(ready.length)}`}
            </Button>
          </Foot>
        </>
      )}
    </div>
  );
}

const BOX =
  'h-touch w-24 rounded border border-error bg-surface-bright px-3 text-right text-body-lg';

/** What is wrong can be put right here, or emptied. The file itself stays as it is. */
function Row({
  row,
  problem,
  onChange,
}: {
  row: FileRow;
  problem: RowProblem | undefined;
  onChange: (to: Partial<FileRow>) => void;
}) {
  // A field stays while somebody corrects it, or it would go at the first good digit.
  const [asked, setAsked] = useState<ReadonlySet<RowProblem>>(
    () => new Set(problem ? [problem] : []),
  );
  if (problem && !asked.has(problem)) setAsked(new Set([...asked, problem]));
  const unit = row.unit === undefined ? '' : ` ${unitText(row.unit)}`;
  const words = [
    row.amount === '' ? 'Not counted' : `${row.amount}${unit}`,
    ...(row.low === '' ? [] : [`low at ${row.low}${unit}`]),
  ].join(', ');
  return (
    <li
      className={`flex min-h-14 flex-wrap items-center gap-3 px-4 py-2 ${
        isLeftOut(problem) ? 'text-on-surface-variant' : ''
      }`}
    >
      <span className="min-w-0 grow">
        <span className="block text-label-lg break-words">{row.name}</span>
        <span className="block text-caption text-on-surface-variant">
          {problem ? WORDS[problem] : words}
        </span>
      </span>
      {asked.has('no_unit') && (
        <Select
          label={`Unit of ${row.name}`}
          hideLabel
          className="w-32"
          value={row.unit ?? ''}
          options={[
            { value: '', label: 'Unit' },
            ...UNITS.map((one) => ({ value: one, label: unitText(one) })),
          ]}
          onChange={(one) => onChange({ unit: one === '' ? undefined : (one as Unit) })}
        />
      )}
      {asked.has('amount') && (
        <input
          aria-label={`In stock of ${row.name}`}
          value={row.amount}
          maxLength={14}
          onChange={(e) => onChange({ amount: e.target.value.trim() })}
          className={BOX}
        />
      )}
      {asked.has('low') && (
        <input
          aria-label={`Low level of ${row.name}`}
          value={row.low}
          maxLength={14}
          onChange={(e) => onChange({ low: e.target.value.trim() })}
          className={BOX}
        />
      )}
    </li>
  );
}
