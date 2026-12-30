import { OfflineError, type SignedInPerson } from '@flicker/station/offline';
import { QrError, type Preview, type Qr } from '@flicker/station/qr';
import { Button, Chip, Dialog, PinPad } from '@flicker/ui';
import { TriangleAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import { Failure } from '../base/parts';
import { offline } from '../offline/client';
import { CARD, ViewLines, WARNING } from './parts';

/** Words for what can go wrong while reading or accepting a code. */
export function codeError(error: unknown): string {
  if (error instanceof QrError) {
    if (error.text !== undefined) return error.text;
    return error.code === 'UNKNOWN_KIND'
      ? 'This app does not know what is in that code. Update it when the internet is back.'
      : 'That code could not be read.';
  }
  if (!(error instanceof OfflineError)) return 'Something went wrong. Scan again.';
  switch (error.code) {
    case 'NOT_THIS_RESTAURANT':
      return 'That code is not from this restaurant, or this device needs the internet once.';
    case 'CODE_TOO_OLD':
      return 'That code is older than 12 hours, or a clock is wrong on one of the two phones.';
    case 'CODE_UNREADABLE':
      return 'That code could not be read.';
    case 'DOCK_OFF':
      return 'That feature is switched off, so nothing was added.';
    case 'FEATURES_EXPIRED':
      return 'Connect to the internet first. This device was offline for 14 days.';
    case 'PIN_REQUIRED':
      return 'The screen locked. Sign in again.';
    case 'PIN_INCORRECT':
      return 'Wrong PIN.';
    case 'PIN_LOCKED':
      return 'Too many wrong PINs. Wait a few minutes.';
    case 'PIN_NEEDS_INTERNET':
      return 'Too many wrong PINs. This manager must enter their PIN once with the internet on.';
    case 'NOT_KNOWN_HERE':
      return 'This manager has not signed in on this device lately. Ask another one.';
    case 'NOT_ALLOWED':
      return 'This person may not approve that.';
    case 'APPROVAL_EXPIRED':
      return 'The approval ran out. Enter the PIN again.';
    case 'STORAGE_FULL':
      return 'This device is full. Nothing was added.';
    case 'NOT_SET_UP':
      return 'This browser is not set up for staff.';
    default:
      return 'Something went wrong. Scan again.';
  }
}

/** What a scanned code holds, to look at before anything is saved. */
export function Check({
  qr,
  preview,
  onDone,
}: {
  qr: Qr;
  preview: Preview;
  onDone: (added: number | undefined) => void;
}) {
  const [managers, setManagers] = useState<readonly SignedInPerson[]>();
  const [manager, setManager] = useState<SignedInPerson>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const needs = preview.items.flatMap((i) => (i.needs ? [i.needs] : []));
  const fresh = preview.items.filter((i) => !i.here && !i.clash).length;

  /** Goes up when the PIN box is closed, so that a late answer about the PIN adds nothing. */
  const turn = useRef(0);
  const close = () => {
    turn.current += 1;
    setBusy(false);
    setManagers(undefined);
    setManager(undefined);
    setError(undefined);
  };

  const accept = async (pin?: string) => {
    setBusy(true);
    setError(undefined);
    const mine = turn.current;
    try {
      const approvals =
        pin && manager ? await qr.approve(preview, { staffId: manager.staffId, pin }) : [];
      if (mine !== turn.current) return;
      const { added } = await qr.accept(preview, approvals);
      onDone(added.length);
      return;
    } catch (caught) {
      if (mine !== turn.current) return;
      setError(codeError(caught));
    }
    setBusy(false);
  };

  const askManager = async () => {
    const people = await offline.people().catch(() => []);
    setManagers(people.filter((p) => needs.every((n) => p.permissions.includes(n.action))));
  };

  return (
    <>
      <h2 className="text-heading">Check before adding</h2>
      <p className="text-on-surface-variant">
        {preview.source === 'diner'
          ? 'From a diner’s phone. Nobody has checked it.'
          : `From ${preview.from ?? 'a colleague'}`}
      </p>
      {preview.items.map((item) => (
        <article key={item.id} aria-label={item.view.title} className={CARD}>
          <div className="flex items-start justify-between gap-3 pb-2">
            <h3 className="text-title">{item.view.title}</h3>
            {item.here && <Chip status="synced" label="Already here" />}
            {item.clash && <Chip status="overdue" label="Different here" />}
          </div>
          {item.clash && (
            <p className="pb-2">
              This device has something else saved as this record. It will be left out.
            </p>
          )}
          <ViewLines view={item.view} />
        </article>
      ))}
      {needs.length > 0 && preview.needsManager && (
        <div className={`${WARNING} flex gap-2`}>
          <TriangleAlert aria-hidden className="size-5 shrink-0" />
          <div>
            <p className="text-title">
              {needs.length === 1 ? '1 change needs' : `${needs.length} changes need`} a manager’s
              PIN
            </p>
            {needs.map((n, i) => (
              <p key={i}>{n.text}</p>
            ))}
          </div>
        </div>
      )}
      {!managers && <Failure>{error}</Failure>}
      {fresh === 0 ? (
        <Button block onClick={() => onDone(undefined)}>
          Close
        </Button>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Button look="secondary" disabled={busy} onClick={() => onDone(undefined)}>
            Reject
          </Button>
          <Button busy={busy} onClick={() => void (preview.needsManager ? askManager() : accept())}>
            Accept
          </Button>
        </div>
      )}
      <Dialog open={managers !== undefined} onClose={close} title="Manager’s PIN">
        {manager ? (
          <div className="flex flex-col items-center gap-3">
            <p className="text-title">{manager.name}</p>
            <PinPad onSubmit={(pin) => void accept(pin)} error={error} disabled={busy} />
          </div>
        ) : managers?.length ? (
          <ul aria-label="Managers" className="flex flex-col gap-2">
            {managers.map((person) => (
              <li key={person.staffId}>
                <Button look="secondary" block onClick={() => setManager(person)}>
                  {person.name}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p>
            No manager has signed in on this device in the last 14 days. A manager must sign in here
            once with the internet on.
          </p>
        )}
      </Dialog>
    </>
  );
}
