import { callServer, useDevice, useOnline, useServer } from '@flicker/dock-sdk/ui';
import { CARD, Hint, NeedsInternet, Problem, ROW, useWork } from '@flicker/dock-sdk/counter';
import { Button, Checkbox, PageHeader, Select } from '@flicker/ui';
import { useId, useState } from 'react';
import { readGuests, type FileGuest } from './file';
import { GUESTS, PATH } from './model';
import { REASONS } from './reasons';

/** As many as the server takes at once. */
const PART = 100;
/** More than this is no list of one restaurant's guests. */
const MOST = 5_000;
type Row = FileGuest & { readonly id: string; readonly consentId: string };
interface Counts {
  readonly added: number;
  readonly known: number;
  readonly stopped: number;
  readonly failed: number;
}
const NONE: Counts = { added: 0, known: 0, stopped: 0, failed: 0 };

export function Upload() {
  const input = useId();
  const online = useOnline();
  const onDevice = useDevice() !== undefined;
  const { run, busy } = useWork(REASONS);
  const [problem, setProblem] = useState<string>();
  const [rows, setRows] = useState<readonly Row[]>();
  const [wrong, setWrong] = useState<readonly number[]>([]);
  const [sure, setSure] = useState(false);
  const [done, setDone] = useState(0);
  const [counts, setCounts] = useState<Counts>(NONE);
  const [chosenOutlet, setOutlet] = useState<string>();

  const read = async (file: File | undefined) => {
    if (!file) return;
    setProblem(undefined);
    setRows(undefined);
    setSure(false);
    setDone(0);
    setCounts(NONE);
    const found = readGuests(await file.text());
    setWrong(found.wrong);
    if (found.problem) {
      setProblem('There is no column called Phone. Save the sheet as CSV with the names on top.');
    } else if (found.guests.length === 0)
      setProblem('There is no guest with a phone number in it.');
    else if (found.guests.length > MOST) {
      setProblem(`That is more than ${MOST.toLocaleString('en-IN')} guests. Split the file.`);
    } else {
      // One id for each row from the start, so that sending a part again adds nobody twice.
      setRows(
        found.guests.map((guest) => ({
          ...guest,
          id: crypto.randomUUID(),
          consentId: crypto.randomUUID(),
        })),
      );
    }
  };
  const agreed = rows?.filter((r) => r.agreed).length ?? 0;
  const finished = rows !== undefined && done === rows.length;
  const send = (outletId: string | undefined) =>
    void run(async () => {
      if (!rows) return;
      setProblem(undefined);
      let [at, sum] = [done, counts];
      while (at < rows.length) {
        const part = rows.slice(at, at + PART);
        const now = await callServer<Counts>(`${PATH}/upload`, {
          method: 'POST',
          body: { rows: part, ...(outletId === undefined ? {} : { outletId }) },
        });
        at += part.length;
        sum = {
          added: sum.added + now.added,
          known: sum.known + now.known,
          stopped: sum.stopped + now.stopped,
          failed: sum.failed + now.failed,
        };
        setDone(at);
        setCounts(sum);
      }
    }, setProblem);

  return (
    <>
      <PageHeader back={GUESTS} title="Guests from a file" />
      <NeedsInternet>No internet. Adding guests needs a connection.</NeedsInternet>
      <p>
        Save your list as CSV with these columns: Phone, and if you have them Name, Birthday and
        Agreed.
      </p>
      <Hint>
        Only guests with Yes under Agreed get messages. Whoever stopped messages here stays stopped.
      </Hint>
      <div className="flex flex-col gap-1">
        <label htmlFor={input} className="text-label-lg">
          CSV file
        </label>
        <input
          id={input}
          type="file"
          accept=".csv,text/csv,text/plain"
          disabled={busy || !online}
          className="min-h-touch w-full rounded-md border border-outline bg-surface-bright p-2"
          onChange={(e) => void read(e.target.files?.[0])}
        />
      </div>
      <Problem text={problem} />
      {rows && !finished && (
        <>
          <dl className={CARD}>
            <Fact label="Guests in the file" value={rows.length} />
            <Fact label="Agreed to messages" value={agreed} />
            {wrong.length > 0 && (
              <Fact label="Left out: no usable number, or twice" value={wrong.length} />
            )}
          </dl>
          {wrong.length > 0 && (
            <Hint>
              Left out: {wrong.length === 1 ? 'line' : 'lines'} {wrong.slice(0, 10).join(', ')}
              {wrong.length > 10 ? ' and more' : ''}.
            </Hint>
          )}
          {agreed > 0 && (
            <Checkbox
              label="These guests said yes to messages on WhatsApp"
              hint="A phone number alone is not a yes."
              checked={sure}
              disabled={busy}
              onChange={setSure}
            />
          )}
          {onDevice ? (
            <SendButton
              busy={busy}
              off={!online || (agreed > 0 && !sure)}
              done={done}
              all={rows.length}
              onSend={() => send(undefined)}
            />
          ) : (
            <FromHome chosen={chosenOutlet} onChoose={setOutlet}>
              {(outletId) => (
                <SendButton
                  busy={busy}
                  off={!online || (agreed > 0 && !sure) || outletId === undefined}
                  done={done}
                  all={rows.length}
                  onSend={() => send(outletId)}
                />
              )}
            </FromHome>
          )}
        </>
      )}
      {finished && (
        <section aria-label="Result" className="flex flex-col gap-3">
          <p role="status" className="text-title">
            {counts.added === 1 ? '1 guest added' : `${counts.added} guests added`}
          </p>
          <dl className={CARD}>
            <Fact label="On your list already" value={counts.known} />
            <Fact label="Stopped messages before, kept so" value={counts.stopped} />
            {counts.failed > 0 && <Fact label="Could not be saved" value={counts.failed} />}
          </dl>
          <Button onClick={() => (window.location.hash = GUESTS)}>Show the guests</Button>
        </section>
      )}
    </>
  );
}

const Fact = ({ label, value }: { label: string; value: number }) => (
  <div className={`${ROW} justify-between`}>
    <dt>{label}</dt>
    <dd className="text-label-lg">{value.toLocaleString('en-IN')}</dd>
  </div>
);

function SendButton({
  busy,
  off,
  done,
  all,
  onSend,
}: {
  busy: boolean;
  off: boolean;
  done: number;
  all: number;
  onSend: () => void;
}) {
  return (
    <Button busy={busy} disabled={off} onClick={onSend}>
      {busy || done > 0
        ? `${done} of ${all} added`
        : all === 1
          ? 'Add 1 guest'
          : `Add ${all} guests`}
    </Button>
  );
}

/** An owner's own computer stands in no outlet, and a yes is kept with the place where it was given. */
function FromHome({
  chosen,
  onChoose,
  children,
}: {
  chosen: string | undefined;
  onChoose: (id: string) => void;
  children: (outletId: string | undefined) => React.ReactNode;
}) {
  const { data } = useServer<{ outlets: { id: string; name: string }[] }>('/api/outlets');
  const outlets = data?.outlets ?? [];
  const outletId = chosen ?? outlets[0]?.id;
  return (
    <>
      {outlets.length > 1 && outletId !== undefined && (
        <Select
          label="Where they said yes"
          value={outletId}
          options={outlets.map((o) => ({ value: o.id, label: o.name }))}
          onChange={onChoose}
        />
      )}
      {children(outletId)}
    </>
  );
}
