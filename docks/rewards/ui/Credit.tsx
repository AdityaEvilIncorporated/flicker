import { callServer, replacePage, useOnline, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import {
  ANSWER_MS,
  CARD,
  Hint,
  ManagerYes,
  NeedsInternet,
  Problem,
  readRupees,
  ROW,
  rupees,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import { Button, Field, PageHeader, Select, Sheet, useToast } from '@flicker/ui';
import { useState } from 'react';
import { guestHref, PATH, timeText, type CreditEntry, type MemberView, type Ready } from './model';
import { REASONS } from './reasons';

/** Money that a guest paid ahead. */

const ACTION = 'payments.reverse';
const METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI' },
  { value: 'card', label: 'Card' },
] as const;
type Method = (typeof METHODS)[number]['value'];
const WAYS: Readonly<Record<Method, string>> = { cash: 'cash', upi: 'UPI', card: 'card' };

/** One change, with one id for as long as what is asked stays the same. */
function useSave(path: string, asked: object) {
  const about = JSON.stringify(asked);
  const [made, setMade] = useState({ about, id: crypto.randomUUID() });
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork(REASONS);
  if (made.about !== about) setMade({ about, id: crypto.randomUUID() });
  const save = (done: (guest: MemberView) => void, approvalId?: string) =>
    void run(async () => {
      setProblem(undefined);
      const { guest } = await callServer<{ guest: MemberView }>(`${PATH}${path}`, {
        ...{ method: 'POST', timeoutMs: ANSWER_MS },
        body: { id: made.id, ...asked, ...(approvalId === undefined ? {} : { approvalId }) },
      });
      done(guest);
    }, setProblem);
  return { save, busy, problem, id: made.id };
}

function Amount({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  error?: string | undefined;
}) {
  return (
    <Field
      {...{ label, value, error }}
      prefix="₹"
      inputMode="decimal"
      autoComplete="off"
      maxLength={12}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** `guests/credit/<customer>`: the guest pays now, and uses it later. */
export function SellCredit({ customerId }: { customerId: string }) {
  const online = useOnline();
  const toast = useToast();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<Method>('cash');
  const amountPaise = readRupees(amount) ?? 0;
  const { save, busy, problem } = useSave('/credit', { customerId, amountPaise, method });
  return (
    <>
      <PageHeader back={() => window.history.back()} title="Add prepaid credit" />
      <NeedsInternet>No internet. Credit needs a connection.</NeedsInternet>
      <Amount label="The guest pays now" value={amount} onChange={setAmount} />
      <Select label="How" value={method} options={METHODS} onChange={setMethod} />
      <Problem text={problem} />
      <Button
        busy={busy}
        disabled={!online || amountPaise === 0}
        onClick={() =>
          save((guest) => {
            toast(`${rupees(amountPaise)} added`);
            replacePage(guestHref(guest.memberId));
          })
        }
      >
        {amountPaise === 0 ? 'Type the amount' : `I have the ${rupees(amountPaise)}`}
      </Button>
    </>
  );
}

const NAMES: Readonly<Record<CreditEntry['why'], string>> = {
  sold: 'Added',
  used: 'Used',
  returned: 'Back from a bill',
  paid_out: 'Paid out',
  undone: 'Undone',
};

/** On the guest's page. Nothing shows where there is no credit and none can be sold. */
export function GuestCredit({
  guest,
  canChange,
  reload,
}: {
  guest: MemberView;
  canChange: boolean;
  reload: () => void;
}) {
  const { memberId, creditPaise } = guest;
  const ready = useServer<Ready>(`${PATH}/ready`);
  const list = useServer<{ entries: CreditEntry[]; total: number }>(
    `${PATH}/guests/${memberId}/credit?limit=50`,
    { live: true },
  );
  const { isOn, canFinish } = useSignedIn();
  const online = useOnline();
  const [open, setOpen] = useState<'use' | 'out' | CreditEntry>();
  const entries = list.data?.entries ?? [];
  const sells = ready.data?.toSell === true && canChange && !guest.deleted;
  if (!sells && creditPaise === 0 && entries.length === 0) return null;
  const mayFinish = canFinish('rewards') && online;
  const byHand = !(isOn('billing') && isOn('payments'));
  const close = () => setOpen(undefined);
  const done = () => {
    close();
    reload();
    list.reload();
  };
  return (
    <section aria-labelledby="credit" className="flex flex-col gap-2">
      <h2 id="credit" className="flex items-baseline justify-between text-title">
        Prepaid credit
        <span>{rupees(creditPaise)}</span>
      </h2>
      {list.error && !list.data && (
        <Waiting error={list.error} reload={list.reload} what="the credit" />
      )}
      {sells && (
        <Button
          look="secondary"
          disabled={!online}
          onClick={() => (window.location.hash = `#/d/rewards/guests/credit/${guest.customerId}`)}
        >
          Add credit
        </Button>
      )}
      {creditPaise > 0 && mayFinish && (
        <div className="flex gap-2">
          {byHand && !guest.deleted && (
            <Button look="secondary" className="grow" onClick={() => setOpen('use')}>
              Use credit
            </Button>
          )}
          <Button look="secondary" className="grow" onClick={() => setOpen('out')}>
            Pay out
          </Button>
        </div>
      )}
      {entries.length > 0 && (
        <ul aria-label="Credit entries" className={CARD}>
          {entries.map((entry) => (
            <li key={entry.id} className={ROW}>
              <span className="flex min-w-0 grow flex-col">
                <span className="text-label-lg">
                  {NAMES[entry.why]} {rupees(Math.abs(entry.amountPaise))}
                </span>
                <span className="text-on-surface-variant">
                  {timeText(entry.at)}
                  {entry.method !== null && `, ${WAYS[entry.method]}`}
                  {entry.billNumber !== null && `, bill ${entry.billNumber}`}
                </span>
              </span>
              {entry.undoPaise > 0 && mayFinish && (
                <Button
                  look="quiet"
                  aria-label={`Undo ${NAMES[entry.why].toLowerCase()} ${rupees(Math.abs(entry.amountPaise))}`}
                  onClick={() => setOpen(entry)}
                >
                  Undo
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open === 'use' && <UseSheet guest={guest} onClose={close} onDone={done} />}
      {open === 'out' && <PayOutSheet guest={guest} onClose={close} onDone={done} />}
      {typeof open === 'object' && <UndoSheet entry={open} onClose={close} onDone={done} />}
    </section>
  );
}

interface SheetProps {
  readonly guest: MemberView;
  readonly onClose: () => void;
  readonly onDone: () => void;
}

/** Only where no bill can say what is open: staff type how much. */
function UseSheet({ guest: { memberId, creditPaise }, onClose, onDone }: SheetProps) {
  const [amount, setAmount] = useState('');
  const amountPaise = readRupees(amount) ?? 0;
  const path = `/guests/${memberId}/credit/use`;
  const { save, busy, problem } = useSave(path, { amountPaise, bill: null });
  const isTooMuch = amountPaise > creditPaise;
  return (
    <Sheet
      open
      onClose={onClose}
      title="Use credit"
      actions={
        <Button
          block
          busy={busy}
          disabled={amountPaise === 0 || isTooMuch}
          onClick={() => save(onDone)}
        >
          {amountPaise === 0 ? 'Type the amount' : `Use ${rupees(amountPaise)}`}
        </Button>
      }
    >
      <Amount
        label="What the guest pays with it"
        value={amount}
        onChange={setAmount}
        error={isTooMuch ? `They have ${rupees(creditPaise)}.` : undefined}
      />
      <Problem text={problem} />
    </Sheet>
  );
}

function PayOutSheet({ guest: { memberId, creditPaise }, onClose, onDone }: SheetProps) {
  const { can } = useSignedIn();
  const [amount, setAmount] = useState(String(creditPaise / 100));
  const [method, setMethod] = useState<Method>('cash');
  const [asking, setAsking] = useState(false);
  const amountPaise = readRupees(amount) ?? 0;
  const path = `/guests/${memberId}/credit/pay-out`;
  const { save, busy, problem, id } = useSave(path, { amountPaise, method });
  const isTooMuch = amountPaise > creditPaise;
  return (
    <Sheet
      open
      onClose={onClose}
      title={asking ? `Pay out ${rupees(amountPaise)}?` : 'Pay out credit'}
      actions={
        asking ? undefined : (
          <Button
            block
            busy={busy}
            disabled={amountPaise === 0 || isTooMuch}
            onClick={() => (can(ACTION) ? save(onDone) : setAsking(true))}
          >
            {amountPaise === 0 ? 'Type the amount' : `Pay out ${rupees(amountPaise)}`}
          </Button>
        )
      }
    >
      {asking ? (
        <>
          <Problem text={problem} />
          <ManagerYes
            {...{ action: ACTION, recordId: id, amountPaise, disabled: busy }}
            onYes={(approvalId) => save(onDone, approvalId)}
          />
        </>
      ) : (
        <>
          <Amount
            label="The guest gets"
            value={amount}
            onChange={setAmount}
            error={isTooMuch ? `They have ${rupees(creditPaise)}.` : undefined}
          />
          <Select label="How" value={method} options={METHODS} onChange={setMethod} />
          <Hint>This only writes it down. Hand over the cash, or send it back yourself.</Hint>
          <Problem text={problem} />
        </>
      )}
    </Sheet>
  );
}

/** What happens then, in words. */
function undoText({ why, undoPaise, billNumber }: CreditEntry): string {
  const sum = rupees(undoPaise);
  if (why === 'sold') return `The guest loses ${sum} of credit. Give back what they paid.`;
  if (billNumber === null) return `${sum} goes back to the credit.`;
  return `${sum} goes back to the credit, and is to pay again on bill ${billNumber}.`;
}

function UndoSheet({
  entry,
  onClose,
  onDone,
}: {
  entry: CreditEntry;
  onClose: () => void;
  onDone: () => void;
}) {
  const { can } = useSignedIn();
  const { save, busy, problem } = useSave(`/credit/${entry.id}/undo`, {});
  return (
    <Sheet open onClose={onClose} title="Undo this entry?">
      <p>{undoText(entry)}</p>
      <Problem text={problem} />
      {can(ACTION) ? (
        <Button busy={busy} onClick={() => save(onDone)}>
          Undo
        </Button>
      ) : (
        <ManagerYes
          {...{ action: ACTION, recordId: entry.id, amountPaise: entry.undoPaise, disabled: busy }}
          onYes={(approvalId) => save(onDone, approvalId)}
        />
      )}
    </Sheet>
  );
}

/** Pays a bill with it: as much as there is, and as is open. First whose credit it is. */
export function PayWithCredit({
  billId,
  duePaise,
  noted,
  onClose,
  onDone,
}: {
  billId: string;
  duePaise: number;
  noted: MemberView;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const { memberId, creditPaise } = noted;
  const amountPaise = Math.min(creditPaise, duePaise);
  const { save, busy, problem } = useSave(`/guests/${memberId}/credit/use`, {
    ...{ amountPaise, bill: { billId, duePaise } },
  });
  const rest = duePaise - amountPaise;
  return (
    <Sheet
      open
      onClose={onClose}
      title="Pay with prepaid credit"
      actions={
        <Button
          block
          busy={busy}
          onClick={() =>
            save(() => {
              toast(`${rupees(amountPaise)} paid with credit`);
              onDone();
            })
          }
        >
          Use {rupees(amountPaise)}
        </Button>
      }
    >
      <p>
        {noted.name ?? 'The guest'} has {rupees(creditPaise)}.{' '}
        {rest > 0
          ? `${rupees(rest)} of the bill is still to pay after this.`
          : `${rupees(creditPaise - amountPaise)} is left after this.`}
      </p>
      <Problem text={problem} />
    </Sheet>
  );
}
