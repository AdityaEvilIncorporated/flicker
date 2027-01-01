import { useServer } from '@flicker/dock-sdk/ui';
import { Button, PageHeader, Select } from '@flicker/ui';
import { useId, useState } from 'react';
import { Group, Hint, PAGE, post, Problem, problemText, useWork, Waiting } from './common';
import { decodeFile, readAttendance, type FileEntry } from './file';
import { HERE_HREF, STAFF_PATH, type Person } from './model';

/** How many the server takes at once. */
const AT_ONCE = 1_500;
const MOST_BYTES = 5 * 1024 * 1024;
const NOBODY = 'nobody';

interface Names {
  readonly names: readonly { readonly fileName: string; readonly staffId: string }[];
  readonly people: readonly Person[];
}
type Row = FileEntry & { readonly id: string };
interface Chosen {
  readonly rows: readonly Row[];
  readonly skipped: number;
}
interface Sum {
  readonly added: number;
  readonly there: number;
  readonly wrong: number;
}

const many = (count: number) => `${count} ${count === 1 ? 'entry' : 'entries'}`;
const plain = (name: string) => name.trim().toLowerCase().replaceAll(/\s+/g, ' ');

export function FilePage({ canChange }: { canChange: boolean }) {
  const known = useServer<Names>(`${STAFF_PATH}/file-names`);
  const [chosen, setChosen] = useState<Chosen>();
  const [problem, setProblem] = useState<string>();
  const [sum, setSum] = useState<Sum>();
  const input = useId();

  async function open(file: File | undefined) {
    if (!file) return;
    setSum(undefined);
    setChosen(undefined);
    setProblem(undefined);
    const text =
      file.size > MOST_BYTES ? undefined : decodeFile(new Uint8Array(await file.arrayBuffer()));
    if (text === undefined) {
      setProblem('This is not a CSV or text file. In Excel, save it as CSV first.');
      return;
    }
    const read = readAttendance(text);
    if (!read || read.entries.length === 0) {
      setProblem('No names with days and times were found in this file.');
      return;
    }
    const rows = read.entries.map((one) => ({
      ...one,
      name: one.name.slice(0, 80),
      id: crypto.randomUUID(),
    }));
    setChosen({ rows, skipped: read.skipped });
  }

  return (
    <div className={PAGE}>
      <PageHeader title="From a fingerprint machine" back={HERE_HREF} />
      {sum ? (
        <div role="status" className="flex flex-col gap-1">
          <p className="text-headline">{many(sum.added)} added</p>
          {sum.there > 0 && (
            <Hint>
              {many(sum.there)} left out, because there is one at that time or it was removed.
            </Hint>
          )}
          {sum.wrong > 0 && <Hint>{many(sum.wrong)} left out, because the times cannot be.</Hint>}
        </div>
      ) : (
        <Hint>
          Save its report as a CSV or text file with names, days and times. The same file twice adds
          nothing.
        </Hint>
      )}
      <Problem text={problem} />
      {canChange && (
        <div>
          <input
            id={input}
            type="file"
            accept=".csv,.txt,.dat,.tsv,text/csv,text/plain"
            className="peer sr-only"
            onChange={(e) => {
              void open(e.target.files?.[0]).catch(() =>
                setProblem('This file could not be read.'),
              );
              e.target.value = '';
            }}
          />
          <label
            htmlFor={input}
            className="inline-flex min-h-touch cursor-pointer items-center rounded bg-surface-high px-5 text-label-lg peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary"
          >
            {chosen || sum ? 'Choose another file' : 'Choose file'}
          </label>
        </div>
      )}
      {chosen &&
        (known.data ? (
          <Match
            key={chosen.rows[0]?.id}
            {...chosen}
            known={known.data}
            onDone={(done) => {
              setChosen(undefined);
              setSum(done);
              known.reload();
            }}
          />
        ) : (
          <Waiting error={known.error} reload={() => known.reload()} />
        ))}
    </div>
  );
}

/** Who is who: the machine writes names and numbers in its own way. Remembered for the next file. */
function Match({
  rows,
  skipped,
  known,
  onDone,
}: Chosen & { known: Names; onDone: (sum: Sum) => void }) {
  const people = known.people.filter((one) => one.active);
  const counts = new Map<string, number>();
  for (const { name } of rows) counts.set(name, (counts.get(name) ?? 0) + 1);
  const [matched, setMatched] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      [...counts.keys()].map((name) => {
        const before = known.names.find((one) => one.fileName === name)?.staffId;
        const same = people.filter((one) => plain(one.name) === plain(name));
        const found = people.some((one) => one.id === before) ? before : undefined;
        return [name, found ?? (same.length === 1 ? same[0]?.id : undefined) ?? ''];
      }),
    ),
  );
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork();
  const isPerson = (staffId: string | undefined) => staffId !== '' && staffId !== NOBODY;
  const ready = rows.filter((row) => isPerson(matched[row.name]));
  const unsure = Object.values(matched).filter((one) => one === '').length;

  const send = () =>
    run(
      async () => {
        setProblem(undefined);
        const names = Object.entries(matched)
          .filter(([, staffId]) => isPerson(staffId))
          .map(([fileName, staffId]) => ({ fileName, staffId }));
        const sum = { added: 0, there: 0, wrong: 0 };
        for (let from = 0; from < ready.length; from += AT_ONCE) {
          const part = ready.slice(from, from + AT_ONCE).map(({ id, name, inAt, outAt }) => ({
            ...{ id, staffId: matched[name], inAt, outAt },
          }));
          // A second try adds nothing twice, because each entry has its own id.
          const one = await post<Sum>('/file', crypto.randomUUID(), { rows: part, names });
          sum.added += one.added;
          sum.there += one.there;
          sum.wrong += one.wrong;
        }
        onDone(sum);
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <>
      <Group
        title="Who is who"
        note={
          skipped === 0
            ? `${many(rows.length)} in this file.`
            : `${many(rows.length)} in this file. ${skipped} more could not be read.`
        }
      >
        {[...counts].map(([name, count]) => (
          <li key={name} className="flex items-center gap-3 px-4 py-2">
            <span className="min-w-0 flex-1">
              <span className="block text-label-lg break-words">{name}</span>
              <span className="block text-caption text-on-surface-variant">{many(count)}</span>
            </span>
            <Select
              label={`${name} is`}
              hideLabel
              className="min-w-0 flex-1"
              value={matched[name] ?? ''}
              options={[
                { value: '', label: 'Choose' },
                ...people.map((one) => ({ value: one.id, label: one.name })),
                { value: NOBODY, label: 'Leave out' },
              ]}
              onChange={(staffId) => setMatched({ ...matched, [name]: staffId })}
            />
          </li>
        ))}
      </Group>
      <Problem text={problem} />
      <Button
        block
        disabled={unsure > 0 || ready.length === 0}
        busy={busy}
        onClick={() => void send()}
      >
        {unsure > 0
          ? `Choose who ${unsure === 1 ? '1 person is' : `${unsure} people are`}`
          : `Add ${many(ready.length)}`}
      </Button>
    </>
  );
}
