import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import {
  Button,
  ErrorState,
  Field,
  Loading,
  QrDisplay,
  Select,
  Sheet,
  useToast,
} from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import { useAction, Warning, type Me } from './common';
import { tableLink } from './link';
import { ManagerPin } from './ManagerPin';
import { QR_PATH, reasonOf, rupees, type Code, type Place } from './model';

const KINDS = [
  { value: 'room', label: 'Room' },
  { value: 'outdoor', label: 'Outdoor spot' },
  { value: 'table', label: 'Table' },
] as const;
type Kind = (typeof KINDS)[number]['value'];

export function AddPlace({
  tables,
  onClose,
  reload,
}: {
  /** Whether tables are kept here, because the Tables dock is off. */
  tables: boolean;
  onClose: () => void;
  reload: () => void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const [kind, setKind] = useState<Kind>(tables ? 'table' : 'room');
  const [name, setName] = useState('');
  const { run, busy } = useAction(reload);
  const toast = useToast();
  return (
    <Sheet open onClose={onClose} title="Add a place">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await callServer(`${QR_PATH}/places`, {
              method: 'POST',
              body: { id, kind, name: name.trim() },
            });
            toast(`${name.trim()} added`);
            onClose();
          });
        }}
      >
        <Select
          label="Kind"
          value={kind}
          options={KINDS.filter((k) => tables || k.value !== 'table')}
          onChange={setKind}
        />
        <Field
          label="Name"
          value={name}
          maxLength={120}
          hint="Such as Room 101 or Garden 2"
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" busy={busy} disabled={name.trim() === ''}>
          Add place
        </Button>
      </form>
    </Sheet>
  );
}

interface Unfinished {
  readonly waitingOrders: number;
  readonly unpaidOrders: number;
  readonly unpaidPaise: number;
}

export function PlaceSheet({
  place,
  me,
  mayChange,
  mayFree,
  onClose,
  reload,
}: {
  place: Place;
  me: Me;
  mayChange: boolean;
  mayFree: boolean;
  onClose: () => void;
  reload: () => void;
}) {
  const local = place.source === 'local';
  const [step, setStep] = useState<'show' | 'rename' | 'replace' | 'archive' | 'free'>('show');
  const [name, setName] = useState(place.name);
  const [unfinished, setUnfinished] = useState<Unfinished>();
  const [archiveAsks, setArchiveAsks] = useState(false);
  const [code, setCode] = useState<Code>();
  const [codeFailed, setCodeFailed] = useState(false);
  const { run, busy } = useAction(reload);
  const toast = useToast();
  const path = `${QR_PATH}/places/${place.placeId}`;

  const loadCode = useCallback(() => {
    setCodeFailed(false);
    callServer<{ codes: Code[] }>(`${QR_PATH}/places/codes`, {
      method: 'POST',
      body: { placeIds: [place.placeId] },
    }).then(
      (answer) => setCode(answer.codes[0]),
      () => setCodeFailed(true),
    );
  }, [place.placeId]);
  const showsCode = me.manage && mayChange;
  useEffect(() => {
    if (showsCode) loadCode();
  }, [showsCode, loadCode]);

  /** Frees it, or keeps what the server says is still open. Gives false for the second. */
  async function freeIt(body: object): Promise<boolean> {
    try {
      await callServer(`${path}/free`, { method: 'POST', body });
    } catch (error) {
      if (reasonOf(error) !== 'open_orders' || !(error instanceof ServerError)) throw error;
      setUnfinished(error.body as Unfinished);
      return false;
    }
    toast(`${place.name} is free`);
    onClose();
    return true;
  }
  const free = () => run(() => freeIt(unfinished ? { confirm: true } : {}), undefined, 'free');

  /** With a manager's yes. What goes wrong is thrown, to be shown on the pad. */
  async function freeUnpaid(approvalId: string) {
    try {
      await freeIt({ confirm: true, approvalId });
    } catch (error) {
      if (!(error instanceof ServerError) || error.code !== 'APPROVAL_REQUIRED') throw error;
      // The sum the manager saw is no longer the sum. Ask again what is open now.
      if (!(await freeIt({}))) {
        throw new Error('This has changed. Check the sum, then enter the PIN again.', {
          cause: error,
        });
      }
    } finally {
      reload();
    }
  }

  const archive = (confirm: boolean) =>
    run(
      async () => {
        await callServer(`${path}/archive`, { method: 'POST', body: { confirm } });
        toast(`${place.name} removed`);
        onClose();
      },
      (error) => {
        if (reasonOf(error) !== 'place_has_open_work') return false;
        setArchiveAsks(true);
        return true;
      },
      'archive',
    );

  const needsPin = unfinished !== undefined && unfinished.unpaidOrders > 0 && me.kind === 'staff';

  return (
    <Sheet open onClose={onClose} title={place.name}>
      {step === 'show' && (
        <div className="flex flex-col gap-3">
          {showsCode &&
            (codeFailed ? (
              <ErrorState
                title="Could not get the code"
                action={<Button onClick={loadCode}>Try again</Button>}
              >
                Check the internet, then try again.
              </ErrorState>
            ) : code ? (
              <>
                <QrDisplay
                  value={tableLink(window.location, code.code)}
                  label={`Code of ${place.name}`}
                />
                <p className="break-all text-center text-caption text-on-surface-variant">
                  {tableLink(window.location, code.code)}
                </p>
              </>
            ) : (
              <Loading rows={1} />
            ))}
          {local && me.serve && mayFree && place.sittingId !== null && (
            <Button onClick={() => setStep('free')}>Mark free</Button>
          )}
          {place.practice && <p>This code is only for practice. Do not put it on a table.</p>}
          {local && !place.practice && me.manage && mayChange && (
            <Button look="secondary" onClick={() => setStep('rename')}>
              Rename
            </Button>
          )}
          {showsCode && code && (
            <Button look="secondary" onClick={() => setStep('replace')}>
              Make a new code
            </Button>
          )}
          {local && me.manage && mayChange && (
            <Button look="quiet" onClick={() => setStep('archive')}>
              Remove this place
            </Button>
          )}
          {!local && <p className="text-on-surface-variant">This table is changed in Tables.</p>}
        </div>
      )}
      {step === 'rename' && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              async () => {
                await callServer(path, { method: 'PATCH', body: { name: name.trim() } });
                toast('Renamed. Print its code again if the name is on the paper.');
                onClose();
              },
              undefined,
              'rename',
            );
          }}
        >
          <Field
            label="Name"
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" busy={busy} disabled={name.trim() === ''}>
            Save name
          </Button>
        </form>
      )}
      {step === 'replace' && (
        <div className="flex flex-col gap-3">
          <p>The printed code of {place.name} stops working at once. Print the new one.</p>
          <Button
            look="danger"
            busy={busy}
            onClick={() =>
              void run(async () => {
                const answer = await callServer<{ code: Code }>(`${path}/code/replace`, {
                  method: 'POST',
                  body: { codeId: code?.id },
                });
                setCode(answer.code);
                setStep('show');
                toast('New code made. Print it again.');
              })
            }
          >
            Make a new code
          </Button>
          <Button look="secondary" onClick={() => setStep('show')}>
            Keep this one
          </Button>
        </div>
      )}
      {step === 'archive' && (
        <div className="flex flex-col gap-3">
          <p>
            {archiveAsks
              ? `Guests or orders are still open at ${place.name}. Removing it ends them.`
              : `Remove ${place.name}? Its printed code stops working. Past orders stay.`}
          </p>
          <Button look="danger" busy={busy} onClick={() => void archive(archiveAsks)}>
            Remove place
          </Button>
          <Button look="secondary" onClick={() => setStep('show')}>
            Keep it
          </Button>
        </div>
      )}
      {step === 'free' && (
        <div className="flex flex-col gap-3">
          {unfinished === undefined ? (
            <p>Have the guests of {place.name} left?</p>
          ) : (
            <Warning>
              {unfinished.waitingOrders > 0 && (
                <p>
                  {unfinished.waitingOrders === 1
                    ? '1 waiting order will be rejected.'
                    : `${unfinished.waitingOrders} waiting orders will be rejected.`}
                </p>
              )}
              {unfinished.unpaidOrders > 0 && (
                <p>
                  {rupees(unfinished.unpaidPaise)} is not paid. Take the payment first, or a manager
                  closes it unpaid.
                </p>
              )}
            </Warning>
          )}
          {needsPin ? (
            <ManagerPin
              action="tables.close_unpaid"
              recordId={place.placeId}
              amountPaise={unfinished.unpaidPaise}
              onApproved={freeUnpaid}
            />
          ) : (
            <Button
              look={unfinished ? 'danger' : 'primary'}
              busy={busy}
              onClick={() => void free()}
            >
              {unfinished ? 'Free anyway' : 'Mark free'}
            </Button>
          )}
          <Button look="secondary" onClick={() => setStep('show')}>
            Keep it open
          </Button>
        </div>
      )}
    </Sheet>
  );
}
