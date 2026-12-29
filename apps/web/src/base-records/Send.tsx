import { OfflineError } from '@flicker/station/offline';
import { createQr, QrError } from '@flicker/station/qr';
import { Button, Checkbox, Empty, QrDisplay } from '@flicker/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Failure } from '../base/parts';
import { offline } from '../offline/client';
import { describe } from './kinds';
import { Busy, CARD, NotADevice, useLocalRecords, useRecordKinds, WARNING } from './parts';
import { rupees, when } from './words';

const SHOW_MS = 600;
const MOST = 50;

function sendError(error: unknown): string {
  if (error instanceof QrError && error.code === 'TOO_LARGE') {
    return 'Too much for one go. Choose fewer records.';
  }
  if (error instanceof OfflineError) {
    if (error.code === 'PIN_REQUIRED') return 'The screen locked. Sign in again.';
    if (error.code === 'TOO_LARGE') return `Choose ${MOST} records or fewer.`;
    if (error.code === 'FEATURES_EXPIRED') return 'Connect to the internet first.';
  }
  return 'The codes could not be made. Try again.';
}

/** The codes of one set, in turn, with a way to stop on one. */
function Codes({ codes, onDone }: { codes: readonly string[]; onDone: () => void }) {
  const [at, setAt] = useState(0);
  const [stopped, setStopped] = useState(false);
  const several = codes.length > 1;

  useEffect(() => {
    if (stopped || !several) return undefined;
    const timer = setInterval(() => setAt((n) => (n + 1) % codes.length), SHOW_MS);
    return () => clearInterval(timer);
  }, [codes, stopped, several]);

  const step = (by: number) => {
    setStopped(true);
    setAt((n) => (n + by + codes.length) % codes.length);
  };
  return (
    <>
      <h2 className="text-center text-heading">Point the other phone here</h2>
      <p className="text-center text-on-surface-variant">
        {several ? 'The codes change by themselves. ' : ''}Hold steady until it has read them.
      </p>
      <QrDisplay
        value={codes[at] ?? ''}
        label="Records for the other phone"
        {...(several ? { part: { at: at + 1, of: codes.length } } : {})}
      />
      {several && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Button
              look="secondary"
              icon={<ChevronLeft aria-hidden className="size-5" />}
              onClick={() => step(-1)}
            >
              Previous
            </Button>
            <Button
              look="secondary"
              icon={<ChevronRight aria-hidden className="size-5" />}
              onClick={() => step(1)}
            >
              Next
            </Button>
          </div>
          {stopped && (
            <Button look="quiet" onClick={() => setStopped(false)}>
              Show in turn
            </Button>
          )}
        </>
      )}
      <Button block onClick={onDone}>
        Done
      </Button>
    </>
  );
}

export default function Send() {
  const { records } = useLocalRecords();
  const kinds = useRecordKinds();
  /** Undefined until the person changes it: then everything waiting is chosen. */
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [codes, setCodes] = useState<readonly string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (codes) return <Codes codes={codes} onDone={() => setCodes(undefined)} />;
  if (records === undefined || kinds === undefined) return <Busy />;
  if (records === null) return <NotADevice />;

  const passable = new Set(kinds.kinds.map((k) => k.kind));
  // Oldest first, so that what is left for later is never what the rest depends on.
  const can = records.filter(
    (r) => passable.has(r.kind) && r.state !== 'stuck' && r.state !== 'seen',
  );
  const waiting = can.filter((r) => r.state === 'waiting');
  const ticked = chosen ?? new Set(waiting.slice(0, MOST).map((r) => r.id));
  const ids = can.filter((r) => ticked.has(r.id)).map((r) => r.id);
  const unticked = waiting.filter((r) => !ticked.has(r.id)).length;
  const cannot = records.filter((r) => r.state === 'waiting' && !passable.has(r.kind)).length;
  const refused = records.filter((r) => r.state === 'stuck').length;
  const leftOut = (cannot > 0 || refused > 0) && (
    <div className={WARNING}>
      {cannot > 0 && (
        <p>
          {cannot === 1 ? '1 waiting record' : `${cannot} waiting records`} cannot be sent by QR
          yet. {cannot === 1 ? 'It stays' : 'They stay'} here and {cannot === 1 ? 'sends' : 'send'}{' '}
          when the internet is back.
        </p>
      )}
      {refused > 0 && (
        <p>
          {refused === 1 ? '1 refused record' : `${refused} refused records`} cannot be sent by QR.{' '}
          <a href="#/records/review" className="underline">
            See To check
          </a>
          .
        </p>
      )}
    </div>
  );

  if (can.length === 0) {
    return (
      <>
        {leftOut}
        <Empty title="Nothing to send by QR">
          Records made on this device that another one can take in show here.
        </Empty>
      </>
    );
  }

  const show = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const qr = createQr({ offline, kinds: kinds.kinds });
      setCodes(await qr.send(ids));
    } catch (caught) {
      setError(sendError(caught));
    }
    setBusy(false);
  };

  return (
    <>
      <p className="text-on-surface-variant">
        Without internet, another phone of this restaurant can take these from your screen.
      </p>
      {leftOut}
      <ul aria-label="Records to send" className={`${CARD} flex flex-col gap-1 py-2`}>
        {can.map((record) => {
          const view = describe(record.kind, record.body, kinds.kinds);
          const hint = [
            when(record.madeAt),
            record.state === 'waiting' ? 'waiting' : 'already sent',
            view.totalPaise === undefined ? undefined : rupees(view.totalPaise),
          ];
          return (
            <li key={record.id}>
              <Checkbox
                label={view.title}
                hint={hint.filter(Boolean).join(' · ')}
                checked={ticked.has(record.id)}
                onChange={(on) => {
                  const next = new Set(ticked);
                  if (on) next.add(record.id);
                  else next.delete(record.id);
                  setChosen(next);
                }}
              />
            </li>
          );
        })}
      </ul>
      <Failure>{error}</Failure>
      <Button
        block
        busy={busy}
        disabled={ids.length === 0 || ids.length > MOST}
        onClick={() => void show()}
      >
        Show {ids.length === 1 ? '1 record' : `${ids.length} records`}
      </Button>
      {ids.length > MOST && <p>Choose {MOST} or fewer.</p>}
      {unticked > 0 && (
        <p>
          {unticked} more waiting {unticked === 1 ? 'record is' : 'records are'} not chosen. Show{' '}
          {unticked === 1 ? 'it' : 'them'} after these.
        </p>
      )}
    </>
  );
}
