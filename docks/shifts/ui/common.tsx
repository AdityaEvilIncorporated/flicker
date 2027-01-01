import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useDevice,
  useDeviceRecords,
  useOnline,
  useServer,
  type DockDevice,
} from '@flicker/dock-sdk/ui';
import {
  Button,
  ErrorState,
  Field,
  Loading,
  PIN_LENGTH,
  PinPad,
  Select,
  useToast,
} from '@flicker/ui';
import { CloudOff } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ACTION, addNotes, NOTES, readRupees, rupees, SHIFTS_PATH, whenText } from './model';

/** How long to wait for the server before something is kept on the device instead. */
export const ANSWER_MS = 8_000;
export const CARD =
  'divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left';
export const PAGE = 'mx-auto flex w-full max-w-md flex-col gap-5';

const REFUSALS: Readonly<Record<string, string>> = {
  held_changed: 'They took or gave back cash just now. Look at the new amount.',
  holds_nothing: 'They have no cash to hand over.',
  id_used: 'This was already saved.',
  needs_approval: 'A manager has to allow this. Enter the PIN again.',
  not_found: 'This is not there any more.',
  other_counter: 'This belongs to another counter. A manager can do it from here.',
  reason_given: 'Somebody else gave a reason just now.',
  reason_needed: 'Say why it is not the same.',
  shift_closed: 'This shift is closed, so nothing in it can change.',
  shift_open: 'A shift is open at this counter already.',
};

export const refusalOf = (error: unknown): string | undefined =>
  error instanceof ServerError
    ? (error.body as { refusal?: { reason: string } } | undefined)?.refusal?.reason
    : undefined;

export function problemText(error: unknown): string {
  const reason = refusalOf(error);
  if (reason !== undefined) return REFUSALS[reason] ?? 'That could not be saved.';
  if (isNoAnswer(error)) {
    return 'No answer from the server. It may or may not have saved. Trying again is safe.';
  }
  return error instanceof ServerError ? error.message : deviceProblem(error);
}

export const Hint = ({ children }: { children: ReactNode }) => (
  <p className="text-on-surface-variant">{children}</p>
);

export const Problem = ({ text }: { text: string | undefined }) =>
  text && (
    <p
      role="alert"
      className="w-full rounded-md border border-error bg-error-container p-3 text-on-error-container"
    >
      {text}
    </p>
  );

export function Waiting({ error, reload }: { error: ServerError | undefined; reload: () => void }) {
  if (!error) return <Loading onRetry={() => reload()} />;
  return (
    <ErrorState
      title={isNoAnswer(error) ? 'No connection' : 'Could not load this'}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {isNoAnswer(error) ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

export function OfflineNote({
  since,
  children,
}: {
  since?: number | undefined;
  children: ReactNode;
}) {
  if (useOnline()) return null;
  return (
    <p
      role="status"
      className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container print:hidden"
    >
      <CloudOff aria-hidden className="size-5 shrink-0" />
      <span>
        {children}
        {since !== undefined && ` Last updated ${whenText(new Date(since).toISOString())}.`}
      </span>
    </p>
  );
}

/** A name and an amount, as on paper. */
export const Pair = ({
  name,
  paise,
  strong = false,
}: {
  name: ReactNode;
  paise: number;
  strong?: boolean;
}) => (
  <p className={`flex justify-between gap-3 ${strong ? 'text-title' : ''}`}>
    <span className="min-w-0 break-words">{name}</span>
    <span className="shrink-0 tabular-nums">{rupees(paise)}</span>
  </p>
);

export const RupeeField = ({
  label,
  value,
  onChange,
  error,
  hint,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  error?: string | undefined;
  hint?: string;
}) => (
  <Field
    label={label}
    prefix="₹"
    inputMode="decimal"
    autoComplete="off"
    maxLength={12}
    value={value}
    error={
      error ?? (value !== '' && readRupees(value) === undefined ? 'Check the amount' : undefined)
    }
    {...(hint === undefined ? {} : { hint })}
    onChange={(e) => onChange(e.target.value)}
  />
);

/** The cash in a drawer: typed as one sum, or counted note by note. */
export function CountCash({
  label,
  onChange,
}: {
  label: string;
  /** Undefined while it is no amount. */
  onChange: (paise: number | undefined) => void;
}) {
  const [byNote, setByNote] = useState(false);
  const [typed, setTyped] = useState('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const count = (key: string, text: string) => {
    const next = { ...counts, [key]: text };
    setCounts(next);
    const isEmpty = Object.values(next).every((v) => v.trim() === '');
    onChange(isEmpty ? undefined : addNotes(next));
  };
  const change = () => {
    setByNote(!byNote);
    setTyped('');
    setCounts({});
    onChange(undefined);
  };
  const sum = addNotes(counts);
  return (
    <div className="flex flex-col items-start gap-1">
      {byNote ? (
        <fieldset className="w-full">
          <legend className="mb-2 text-label">{label}</legend>
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
            {NOTES.map((note) => {
              const many = counts[note] ?? '';
              return (
                <div key={note} className="contents">
                  <span aria-hidden className="text-right tabular-nums">
                    ₹{note} ×
                  </span>
                  <input
                    aria-label={`How many ₹${note} notes`}
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={5}
                    value={many}
                    onChange={(e) => count(String(note), e.target.value)}
                    className="h-touch min-w-0 rounded-md border border-outline bg-surface-bright px-3 text-body-lg"
                  />
                  <span className="min-w-20 text-right text-on-surface-variant tabular-nums">
                    {/^\d+$/.test(many) ? rupees(Number(many) * note * 100) : ''}
                  </span>
                </div>
              );
            })}
            <span aria-hidden className="text-right">
              Coins ₹
            </span>
            <input
              aria-label="Coins, in rupees"
              inputMode="decimal"
              autoComplete="off"
              maxLength={9}
              value={counts['coins'] ?? ''}
              onChange={(e) => count('coins', e.target.value)}
              className="h-touch min-w-0 rounded-md border border-outline bg-surface-bright px-3 text-body-lg"
            />
            <span />
          </div>
          <p role="status" className="mt-3 flex justify-between text-title tabular-nums">
            <span>Together</span>
            <span>{sum === undefined ? 'Check the numbers' : rupees(sum)}</span>
          </p>
        </fieldset>
      ) : (
        <div className="w-full">
          <RupeeField
            label={label}
            value={typed}
            onChange={(text) => {
              setTyped(text);
              onChange(readRupees(text));
            }}
          />
        </div>
      )}
      <button
        type="button"
        onClick={change}
        className="min-h-touch text-label-lg text-primary underline underline-offset-4"
      >
        {byNote ? 'Type the sum instead' : 'Count note by note'}
      </button>
    </div>
  );
}

export interface Manager {
  readonly staffId: string;
  readonly pin: string;
}
/** The PIN was not taken, so it stays on the screen to be typed again. */
export class PinRefused extends Error {}

/** A manager's yes for one change, from the server. Gives the id that the change sends along. */
export async function approve(
  manager: Manager,
  about: { readonly recordId: string; readonly amountPaise: number },
): Promise<string> {
  try {
    const { id } = await callServer<{ id: string }>('/api/approvals', {
      ...{ method: 'POST', timeoutMs: ANSWER_MS },
      body: { id: crypto.randomUUID(), action: ACTION, ...manager, ...about },
    });
    return id;
  } catch (error) {
    if (error instanceof ServerError && error.code.startsWith('PIN')) {
      throw new PinRefused(error.message);
    }
    throw error;
  }
}

interface Person {
  readonly id: string;
  readonly name: string;
}

/** Whose PIN will do: as the server lists them or, without internet, those this device knows. */
function useManagers() {
  const online = useOnline();
  const device = useDevice();
  const listed = useServer<{ staff: (Person & { role: string })[] }>('/api/device');
  const [known, setKnown] = useState<readonly Person[]>();
  const alone = device !== undefined && (!online || isNoAnswer(listed.error));
  useEffect(() => {
    if (!alone) return undefined;
    let gone = false;
    device.approvers(ACTION).then(
      (all) => !gone && setKnown(all.map((p) => ({ id: p.staffId, name: p.name }))),
      () => !gone && setKnown([]),
    );
    return () => void (gone = true);
  }, [alone, device]);
  const managers = alone
    ? known
    : listed.data?.staff.filter((p) => p.role === 'owner' || p.role === 'manager');
  return { managers, alone, error: listed.error, reload: listed.reload };
}

export function ManagerPin({
  onPin,
  error,
  disabled,
}: {
  onPin: (manager: Manager) => void;
  error: string | undefined;
  disabled: boolean;
}) {
  const { managers, alone, error: failed, reload } = useManagers();
  const [chosen, setChosen] = useState('');
  if (!managers) return <Waiting error={alone ? undefined : failed} reload={() => reload()} />;
  const staffId = managers.some((m) => m.id === chosen) ? chosen : managers[0]?.id;
  if (staffId === undefined) {
    return (
      <Hint>
        {alone
          ? 'No manager has signed in here in the last 14 days, so this needs the internet.'
          : 'No manager has a PIN. The owner can add one in Staff.'}
      </Hint>
    );
  }
  return (
    <>
      <Select
        label="Manager"
        value={staffId}
        options={managers.map((m) => ({ value: m.id, label: m.name }))}
        onChange={setChosen}
      />
      <p className="text-center text-label">Manager’s {PIN_LENGTH}-digit PIN</p>
      <PinPad disabled={disabled} error={error} onSubmit={(pin) => onPin({ staffId, pin })} />
    </>
  );
}

/** Sends one change at a time, and says what went wrong. */
export function useWork() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  async function run(work: () => Promise<void>, onProblem?: (error: unknown) => void) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      if (onProblem) onProblem(error);
      else toast(problemText(error), { failed: true });
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return { run, busy };
}

/**
 * Saves a change on the server or, when it does not answer, on the device under the same id. What is
 * on the device already has to go first, so `unsent` sends this one the same way.
 */
export async function saveOrKeep<T>(options: {
  readonly device: DockDevice | undefined;
  readonly unsent: boolean;
  readonly send: () => Promise<T>;
  readonly keep: (device: DockDevice) => Promise<void>;
}): Promise<T | undefined> {
  const { device, unsent, send, keep } = options;
  if (device === undefined || (device.online() && !unsent)) {
    try {
      return await send();
    } catch (error) {
      if (device === undefined || !isNoAnswer(error)) throw error;
    }
  }
  await keep(device);
  return undefined;
}

export const post = <T,>(path: string, recordId: string, body: object) =>
  callServer<T>(`${SHIFTS_PATH}${path}`, {
    ...{ method: 'POST', recordId, timeoutMs: ANSWER_MS, body },
  });

/** This device's records that the server does not have, and a fresh look once some were sent. */
export function useUnsent(reload: () => void) {
  const records = useDeviceRecords();
  const count = records?.length;
  const before = useRef(count);
  useEffect(() => {
    if (count !== undefined && before.current !== undefined && count < before.current) reload();
    before.current = count;
  }, [count, reload]);
  return records;
}
