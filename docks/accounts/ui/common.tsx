import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useOnline,
  useServer,
} from '@flicker/dock-sdk/ui';
import {
  Button,
  Empty,
  ErrorState,
  Field,
  Loading,
  PIN_LENGTH,
  PinPad,
  Select,
  useToast,
  type FieldProps,
} from '@flicker/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { ACCOUNTS_PATH, monthBeside, monthText, rupees, thisMonth } from './model';

const ANSWER_MS = 8_000;
export const PAGE = 'column flex flex-col gap-5';
export const LIST = 'panel-rows divide-y divide-outline-variant';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left';
export const SECOND =
  'inline-flex min-h-touch items-center rounded bg-surface-high px-4 text-label-lg';
export const LINK = 'text-primary underline underline-offset-4';

const REFUSALS: Readonly<Record<string, string>> = {
  bill_missing: 'This bill is not on the server yet. Try again in a moment.',
  bill_void: 'This bill was cancelled.',
  due_changed: 'Somebody took a payment for this bill just now. Look at it again.',
  id_used: 'This was already saved.',
  in_future: 'That day is still to come.',
  more_than_due: 'That is more than is left to pay on the bill.',
  more_than_owed: 'That is more than they owe.',
  needs_approval: 'This is above the limit. A manager has to allow it.',
  no_billing: 'This needs Billing, which is switched off.',
  no_payments: 'Payments is switched off, so the bill cannot be settled.',
  no_photo: 'The photo is gone. Add it again.',
  no_room_for_photos: 'There is no room for more photos. Save this one without.',
  not_found: 'This is not there any more.',
  not_registered: 'Add your GSTIN first.',
  owes_changed: 'What they owe changed just now. Look at it again.',
  paid_since: 'They paid for it since. Take that payment back first.',
  taken_back: 'This was taken back already.',
  too_many: 'The list is full. It holds 1,000 customers.',
  too_old: 'That is more than two years ago.',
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
  <p className="max-w-prose text-on-surface-variant">{children}</p>
);

export const Problem = ({ text }: { text: string | undefined }) =>
  text && (
    <p role="alert" className="w-full rounded bg-error-container p-3 text-on-error-container">
      {text}
    </p>
  );

export function Waiting({ error, reload }: { error: ServerError | undefined; reload: () => void }) {
  if (!error) return <Loading onRetry={() => reload()} />;
  if (error.status === 404) return <Empty title="Not found">This is not there any more.</Empty>;
  return (
    <ErrorState
      title={isNoAnswer(error) ? 'No connection' : 'Could not load this'}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {isNoAnswer(error) ? 'Accounts need the internet. Check it, then try again.' : error.message}
    </ErrorState>
  );
}

/** For what the server has to do. It is switched off without internet, and this says why. */
export const NeedsInternet = () =>
  useOnline() ? null : <Hint>This needs the internet. It is off right now.</Hint>;

/** Buttons at the bottom, in reach while the page scrolls. */
export const Foot = ({ children }: { children: ReactNode }) => (
  <div className="footbar">{children}</div>
);

/** One month after another. The next one is not offered before it began. */
export function MonthPicker({
  month,
  hrefOf,
}: {
  month: string;
  hrefOf: (month: string) => string;
}) {
  const arrow = 'grid size-touch place-items-center rounded';
  const [before, after] = [monthBeside(month, -1), monthBeside(month, 1)];
  return (
    <nav aria-label="Month" className="-mx-3 flex items-center justify-between sm:justify-start">
      <a href={hrefOf(before)} aria-label={monthText(before)} className={arrow}>
        <ChevronLeft aria-hidden className="size-5" />
      </a>
      <h2 aria-live="polite" className="text-center text-title sm:w-48">
        {monthText(month)}
      </h2>
      {month < thisMonth() ? (
        <a href={hrefOf(after)} aria-label={monthText(after)} className={arrow}>
          <ChevronRight aria-hidden className="size-5" />
        </a>
      ) : (
        <span className={arrow} />
      )}
    </nav>
  );
}

/** A heading with the rows that belong to it. */
export function Group({
  title,
  end,
  note,
  children,
}: {
  title: string;
  end?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div>
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="text-title">{title}</h2>
          {end !== undefined && <span className="text-on-surface-variant">{end}</span>}
        </div>
        {note !== undefined && <Hint>{note}</Hint>}
      </div>
      <ul className={LIST}>{children}</ul>
    </section>
  );
}

/** A name, a smaller line under it, and what stands at the end. */
export function Line({
  href,
  onClick,
  name,
  under,
  end,
}: {
  href?: string;
  onClick?: () => void;
  name: ReactNode;
  under?: ReactNode;
  end?: ReactNode;
}) {
  const inside = (
    <>
      <span className="min-w-0 grow">
        <span className="block text-label-lg break-words">{name}</span>
        {under !== undefined && (
          <span className="block text-caption break-words text-on-surface-variant">{under}</span>
        )}
      </span>
      {end !== undefined && <span className="shrink-0 text-right text-label-lg">{end}</span>}
    </>
  );
  return (
    <li>
      {href !== undefined ? (
        <a href={href} className={ROW}>
          {inside}
        </a>
      ) : onClick !== undefined ? (
        <button type="button" onClick={onClick} className={ROW}>
          {inside}
        </button>
      ) : (
        <div className={ROW}>{inside}</div>
      )}
    </li>
  );
}

/** One of a few. The chosen one is black. */
export function Pick<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V | undefined;
  options: readonly { readonly value: V; readonly label: string }[];
  onChange: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <p className="text-label">{label}</p>
      <div className="flex flex-wrap gap-2">
        {options.map((one) => (
          <button
            key={one.value}
            type="button"
            aria-pressed={one.value === value}
            onClick={() => onChange(one.value)}
            className="pick"
          >
            {one.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export const RupeeField = (props: FieldProps) => (
  <Field prefix="₹" inputMode="decimal" autoComplete="off" maxLength={12} {...props} />
);

const OTHER = 'Other';
/** Why, in a few words: one of the usual reasons, or typed. Undefined until there is one. */
export function Why({
  usual,
  onChange,
}: {
  usual: readonly string[];
  onChange: (reason: string | undefined) => void;
}) {
  const [picked, setPicked] = useState<string>();
  return (
    <div className="flex flex-col gap-2">
      <Pick
        label="Reason"
        value={picked}
        options={[...usual, OTHER].map((value) => ({ value, label: value }))}
        onChange={(value) => {
          setPicked(value);
          onChange(value === OTHER ? undefined : value);
        }}
      />
      {picked === OTHER && (
        <Field
          label="What happened"
          maxLength={120}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value.trim() || undefined)}
        />
      )}
    </div>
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

export const post = <T,>(path: string, recordId: string, body: object) =>
  callServer<T>(path.startsWith('/api/') ? path : `${ACCOUNTS_PATH}${path}`, {
    ...{ method: 'POST', recordId, timeoutMs: ANSWER_MS, body },
  });

/** The same id while the same thing is tried again, and a new one for anything else. */
export function useRecordId() {
  const last = useRef<{ what: string; id: string }>(undefined);
  return (what: object): string => {
    const text = JSON.stringify(what);
    if (last.current?.what !== text) last.current = { what: text, id: crypto.randomUUID() };
    return last.current.id;
  };
}

/** The PIN was not taken, so it stays on the screen to be typed again. */
class PinRefused extends Error {}

/** A manager types their PIN for this one bill. `onAllowed` gets what the server then wants to see. */
export function AllowMore({
  recordId,
  amountPaise,
  busy,
  onAllowed,
}: {
  recordId: string;
  amountPaise: number;
  busy: boolean;
  onAllowed: (approvalId: string) => void;
}) {
  const { data, error, reload } = useServer<{
    staff: { id: string; name: string; role: string }[];
  }>('/api/device');
  const [chosen, setChosen] = useState('');
  const [problem, setProblem] = useState<string>();
  const { run, busy: asking } = useWork();
  if (!data) return <Waiting error={error} reload={() => reload()} />;
  const managers = data.staff.filter((one) => one.role === 'owner' || one.role === 'manager');
  const staffId = managers.some((one) => one.id === chosen) ? chosen : managers[0]?.id;
  if (staffId === undefined) {
    return <Hint>No manager has a PIN. The owner can add one in Staff.</Hint>;
  }
  const ask = (pin: string) =>
    run(
      async () => {
        setProblem(undefined);
        const id = crypto.randomUUID();
        try {
          await callServer('/api/approvals', {
            ...{ method: 'POST', timeoutMs: ANSWER_MS },
            body: { id, action: 'credit.over_limit', staffId, pin, recordId, amountPaise },
          });
        } catch (failed) {
          if (failed instanceof ServerError && failed.code.startsWith('PIN')) {
            throw new PinRefused(failed.message);
          }
          throw failed;
        }
        onAllowed(id);
      },
      (failed) => setProblem(failed instanceof PinRefused ? failed.message : problemText(failed)),
    );
  return (
    <div className="flex flex-col gap-3">
      <p>{rupees(amountPaise)} goes above their limit. A manager can allow it.</p>
      <Select
        label="Manager"
        value={staffId}
        options={managers.map((one) => ({ value: one.id, label: one.name }))}
        onChange={setChosen}
      />
      <p className="text-center text-label">Manager’s {PIN_LENGTH}-digit PIN</p>
      <PinPad disabled={busy || asking} error={problem} onSubmit={(pin) => void ask(pin)} />
    </div>
  );
}
