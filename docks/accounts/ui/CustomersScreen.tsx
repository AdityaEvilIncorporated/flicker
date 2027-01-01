import { callServer, leaveTo, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Empty, Field, PageHeader, Sheet, useToast } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { PAID, PAID_BY, type Account, type AccountPage, type Entry, type PaidBy } from '../figures';
import {
  Foot,
  Group,
  Hint,
  Line,
  LIST,
  NeedsInternet,
  PAGE,
  Pick,
  post,
  Problem,
  problemText,
  ROW,
  RupeeField,
  SECOND,
  useRecordId,
  useWork,
  Waiting,
  Why,
} from './common';
import {
  ACCOUNTS_PATH,
  billHref,
  counted,
  customerHref,
  CUSTOMERS_HREF,
  NEW_CUSTOMER_HREF,
  readRupees,
  rupees,
  whenText,
} from './model';

const PATH = `${ACCOUNTS_PATH}/customers`;
const nameOf = ({ name }: Pick<Account, 'name'>) => name ?? 'Deleted customer';

export default function CustomersScreen({ canChange, canFinish, rest }: ScreenProps) {
  const [page, id] = rest.split('/');
  if (page === 'new' && canChange) return <NewAccount />;
  if (page === 'c' && id) return <Customer key={id} {...{ id, canChange, canFinish }} />;
  return <List canChange={canChange} />;
}

function List({ canChange }: { canChange: boolean }) {
  const { data, error, reload } = useServer<{ accounts: readonly Account[] }>(PATH, {
    ...{ live: true, liveEveryMs: 5_000 },
  });
  const owed = data?.accounts.reduce((sum, one) => sum + Math.max(0, one.owesPaise), 0) ?? 0;
  return (
    <div className={PAGE}>
      <PageHeader title="Paying later" />
      {data && data.accounts.length > 0 && (
        <div>
          <p className="figure text-[2.5rem] leading-none">{rupees(owed)}</p>
          <p className="mt-1 text-on-surface-variant">
            owed by {counted(data.accounts.filter((one) => one.owesPaise > 0).length, 'customer')}
          </p>
        </div>
      )}
      {canChange && (
        <div>
          <a href={NEW_CUSTOMER_HREF} className={SECOND}>
            Add a customer
          </a>
        </div>
      )}
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : data.accounts.length === 0 ? (
        <Empty title="Nobody pays later yet">
          Add a customer you trust, with a limit. Their bills can then go on their account.
        </Empty>
      ) : (
        <ul aria-label="Customers" className={LIST}>
          {data.accounts.map((one) => (
            <Line
              key={one.customerId}
              href={customerHref(one.customerId)}
              name={nameOf(one)}
              under={`Limit ${rupees(one.limitPaise)}`}
              end={<Owes paise={one.owesPaise} />}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

const Owes = ({ paise }: { paise: number }) =>
  paise < 0 ? `${rupees(-paise)} too much paid` : rupees(paise);

interface Known {
  readonly id: string;
  readonly name: string | null;
  readonly phone: string | null;
}

/** Somebody from the customer list, or somebody new, and how much they may owe. */
function NewAccount() {
  const [who, setWho] = useState<Known>();
  const [text, setText] = useState('');
  const [found, setFound] = useState<readonly Known[]>();
  const [adding, setAdding] = useState(false);
  const [limit, setLimit] = useState('');
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const look = () =>
    run(
      async () => {
        setProblem(undefined);
        const { customers } = await callServer<{ customers: Known[] }>('/api/customers/search', {
          ...{ method: 'POST', body: { text: text.trim(), limit: 20 } },
        });
        setFound(customers);
      },
      (error) => setProblem(problemText(error)),
    );
  const limitPaise = readRupees(limit);
  const save = () =>
    run(
      async () => {
        if (who === undefined || limitPaise === undefined) return;
        setProblem(undefined);
        const body = { limitPaise };
        await post(`/customers/${who.id}`, recordId({ ...body, id: who.id }), body);
        toast(`${who.name ?? 'The customer'} can pay later now`);
        leaveTo(customerHref(who.id));
      },
      (error) => setProblem(problemText(error)),
    );
  if (who === undefined) {
    return (
      <div className={PAGE}>
        <PageHeader title="Add a customer" back={CUSTOMERS_HREF} />
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void look();
          }}
        >
          <div className="min-w-0 grow">
            <Field
              label="Name, or whole phone number"
              maxLength={120}
              autoComplete="off"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <Button type="submit" look="secondary" busy={busy} disabled={!text.trim() || !online}>
            Find
          </Button>
        </form>
        <Problem text={problem} />
        {found && (
          <ul aria-label="Found" className={LIST}>
            {found.map((one) => (
              <Line
                key={one.id}
                onClick={() => setWho(one)}
                name={one.name ?? 'No name'}
                {...(one.phone === null ? {} : { under: one.phone })}
              />
            ))}
            {found.length === 0 && <li className={ROW}>Nobody like that on your list.</li>}
          </ul>
        )}
        <div>
          <Button look="quiet" onClick={() => setAdding(true)}>
            Somebody new
          </Button>
        </div>
        <NeedsInternet />
        {adding && <NewPerson typed={text} onClose={() => setAdding(false)} onDone={setWho} />}
      </div>
    );
  }
  return (
    <div className={PAGE}>
      <PageHeader title={who.name ?? 'Customer'} back={() => setWho(undefined)} />
      <RupeeField
        label="May owe up to"
        value={limit}
        onChange={(e) => setLimit(e.target.value)}
        hint="More than this needs the PIN of a manager."
      />
      <Problem text={problem} />
      <NeedsInternet />
      <Foot>
        <Button
          block
          busy={busy}
          disabled={limitPaise === undefined || !online}
          onClick={() => void save()}
        >
          Save
        </Button>
      </Foot>
    </div>
  );
}

function NewPerson({
  typed,
  onClose,
  onDone,
}: {
  typed: string;
  onClose: () => void;
  onDone: (one: Known) => void;
}) {
  const isNumber = /^[\d\s+-]+$/.test(typed.trim());
  const [name, setName] = useState(isNumber ? '' : typed.trim());
  const [phone, setPhone] = useState(isNumber ? typed.trim() : '');
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const { run, busy } = useWork();
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const person = { name: name.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}) };
        const id = recordId(person);
        // Somebody with this number may be on the list already. The answer says who it is.
        onDone(await post<Known>('/api/customers', id, { id, ...person }));
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <Sheet
      open
      onClose={onClose}
      title="Somebody new"
      actions={
        <Button block busy={busy} disabled={!name.trim()} onClick={() => void save()}>
          Next
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Field
          label="Name"
          maxLength={120}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="Phone number"
          type="tel"
          placeholder="Optional"
          autoComplete="off"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        <Problem text={problem} />
      </div>
    </Sheet>
  );
}

type Asking = 'paid' | 'owed' | 'limit';

function Customer({
  id,
  canChange,
  canFinish,
}: {
  id: string;
  canChange: boolean;
  canFinish: boolean;
}) {
  const path = `${PATH}/${id}`;
  const { data, error, reload } = useServer<AccountPage>(path, { live: true });
  const [older, setOlder] = useState<readonly Entry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking>();
  const [back, setBack] = useState<Entry>();
  const online = useOnline();
  const { run, busy } = useWork();
  useEffect(() => {
    setOlder([]);
    setNext(data?.next ?? null);
  }, [data]);
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Customer" back={CUSTOMERS_HREF} />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  const { account } = data;
  const { owesPaise, limitPaise } = account;
  const isThere = account.name !== null;
  const more = () =>
    run(async () => {
      const page = await callServer<AccountPage>(`${path}?after=${next}`);
      setOlder([...older, ...page.entries]);
      setNext(page.next);
    });
  const done = () => {
    setAsking(undefined);
    setBack(undefined);
    reload();
  };
  return (
    <div className={PAGE}>
      <PageHeader title={nameOf(account)} back={CUSTOMERS_HREF} />
      <div>
        <p className="figure text-[3rem] leading-none">{rupees(Math.abs(owesPaise))}</p>
        <p className="mt-1 text-on-surface-variant">
          {owesPaise < 0
            ? 'too much paid. A bill they had paid for became less.'
            : `owed, of at most ${rupees(limitPaise)}`}
        </p>
      </div>
      {owesPaise < 0 && (
        <Hint>
          It counts for their next bill. If you give the money back instead, add that sum to what
          they owe, with a note.
        </Hint>
      )}
      <NeedsInternet />
      <div className="flex flex-wrap gap-2">
        {canFinish && owesPaise > 0 && (
          <Button disabled={!online} onClick={() => setAsking('paid')}>
            They paid
          </Button>
        )}
        {canChange && isThere && (
          <>
            <Button look="secondary" disabled={!online} onClick={() => setAsking('owed')}>
              Add what they owe
            </Button>
            <Button look="secondary" disabled={!online} onClick={() => setAsking('limit')}>
              Change limit
            </Button>
          </>
        )}
      </div>
      {data.total > 0 && (
        <Group title="On this account">
          {[...data.entries, ...older].map((one) => (
            <EntryLine
              key={one.id}
              entry={one}
              onTakeBack={canFinish && online ? () => setBack(one) : undefined}
            />
          ))}
        </Group>
      )}
      {next !== null && (
        <Button look="secondary" busy={busy} onClick={() => void more()}>
          Show older
        </Button>
      )}
      {asking === 'paid' && <Paid {...{ account, onClose: () => setAsking(undefined), done }} />}
      {asking === 'owed' && <Owed {...{ account, onClose: () => setAsking(undefined), done }} />}
      {asking === 'limit' && <Limit {...{ account, onClose: () => setAsking(undefined), done }} />}
      {back && <TakeBack entry={back} onClose={() => setBack(undefined)} done={done} />}
    </div>
  );
}

function EntryLine({ entry, onTakeBack }: { entry: Entry; onTakeBack: (() => void) | undefined }) {
  const { kind, amountPaise, billId, paidBy } = entry;
  const names: Readonly<Record<Entry['kind'], string>> = {
    bill: `Bill ${entry.billNumber}`,
    bill_less: `Bill ${entry.billNumber} became less`,
    owed: 'Added by hand',
    paid: `Paid by ${paidBy === null ? '' : PAID[paidBy]}`,
    taken_back: 'Taken back',
  };
  const under = [
    whenText(entry.at),
    entry.by,
    entry.approvedBy !== null && `allowed by ${entry.approvedBy}`,
    entry.note,
  ]
    .filter(Boolean)
    .join(', ');
  const mayGoBack = (kind === 'owed' || kind === 'paid') && !entry.isTakenBack;
  const name = <span className={entry.isTakenBack ? 'line-through' : ''}>{names[kind]}</span>;
  const paise = amountPaise < 0 ? `− ${rupees(-amountPaise)}` : rupees(amountPaise);
  return (
    <li className={ROW}>
      <span className="min-w-0 grow">
        <span className="block text-label-lg break-words">
          {billId === null ? (
            name
          ) : (
            <a href={billHref(billId)} className="underline underline-offset-4">
              {name}
            </a>
          )}
        </span>
        <span className="block text-caption break-words text-on-surface-variant">{under}</span>
      </span>
      {mayGoBack && onTakeBack && (
        <Button look="quiet" aria-label={`Take back ${names[kind]}, ${paise}`} onClick={onTakeBack}>
          Take back
        </Button>
      )}
      <span className="shrink-0 text-label-lg tabular-nums">{paise}</span>
    </li>
  );
}

interface FormProps {
  readonly account: Account;
  readonly onClose: () => void;
  readonly done: () => void;
}

function Paid({ account: { customerId, owesPaise }, onClose, done }: FormProps) {
  // As it was when this opened. If it changes meanwhile the server says so.
  const [owed] = useState(owesPaise);
  const [amount, setAmount] = useState(String(owed / 100));
  const [paidBy, setPaidBy] = useState<PaidBy>();
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const toast = useToast();
  const { run, busy } = useWork();
  const amountPaise = readRupees(amount);
  const isTooMuch = amountPaise !== undefined && amountPaise > owed;
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = { amountPaise, owesPaise: owed, paidBy, note: note.trim() || null };
        await post(`/customers/${customerId}/paid`, recordId(body), body);
        toast(`${rupees(amountPaise ?? 0)} paid`);
        done();
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <Sheet
      open
      onClose={onClose}
      title="They paid"
      actions={
        <Button
          block
          busy={busy}
          disabled={!amountPaise || isTooMuch || paidBy === undefined}
          onClick={() => void save()}
        >
          Save payment
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <RupeeField
          label="Amount"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          error={isTooMuch ? `They owe ${rupees(owed)}.` : undefined}
        />
        <Pick
          label="Paid by"
          value={paidBy}
          options={PAID_BY.map((value) => ({ value, label: PAID[value] }))}
          onChange={setPaidBy}
        />
        {paidBy === 'cash' && (
          <Hint>
            If it goes into a drawer with an open shift, add it there too, as cash put in. Otherwise
            the count will be over.
          </Hint>
        )}
        <Field
          label="Note"
          placeholder="Optional"
          maxLength={120}
          autoComplete="off"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <Problem text={problem} />
      </div>
    </Sheet>
  );
}

function Owed({ account: { customerId }, onClose, done }: FormProps) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const { run, busy } = useWork();
  const amountPaise = readRupees(amount);
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = { amountPaise, note: note.trim() };
        await post(`/customers/${customerId}/owed`, recordId(body), body);
        done();
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <Sheet
      open
      onClose={onClose}
      title="Add what they owe"
      actions={
        <Button
          block
          busy={busy}
          disabled={!amountPaise || !note.trim()}
          onClick={() => void save()}
        >
          Add
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Hint>
          For what stood in a notebook until now. A bill goes on an account from its own page.
        </Hint>
        <RupeeField label="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <Field
          label="What it is for"
          maxLength={120}
          autoComplete="off"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <Problem text={problem} />
      </div>
    </Sheet>
  );
}

function Limit({ account: { customerId, limitPaise: now }, onClose, done }: FormProps) {
  const [limit, setLimit] = useState(String(now / 100));
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const { run, busy } = useWork();
  const limitPaise = readRupees(limit);
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = { limitPaise };
        await post(`/customers/${customerId}`, recordId(body), body);
        done();
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <Sheet
      open
      onClose={onClose}
      title="Change limit"
      actions={
        <Button block busy={busy} disabled={limitPaise === undefined} onClick={() => void save()}>
          Save limit
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <RupeeField
          label="May owe up to"
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
          hint="With 0, each new bill needs the PIN of a manager."
        />
        <Problem text={problem} />
      </div>
    </Sheet>
  );
}

const WHY = ['Typed twice', 'Wrong amount', 'Wrong customer'] as const;

function TakeBack({
  entry,
  onClose,
  done,
}: {
  entry: Entry;
  onClose: () => void;
  done: () => void;
}) {
  const [reason, setReason] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const { run, busy } = useWork();
  const takeBack = () =>
    run(
      async () => {
        setProblem(undefined);
        await post(`/entries/${entry.id}/take-back`, recordId({ reason }), { reason });
        done();
      },
      (error) => setProblem(problemText(error)),
    );
  const paise = rupees(Math.abs(entry.amountPaise));
  return (
    <Dialog
      open
      onClose={onClose}
      title={entry.kind === 'paid' ? 'Take this payment back?' : 'Take this back?'}
      actions={
        <>
          <Button look="secondary" onClick={onClose}>
            Keep it
          </Button>
          <Button look="danger" busy={busy} disabled={!reason} onClick={() => void takeBack()}>
            Take back
          </Button>
        </>
      }
    >
      <p>
        {entry.kind === 'paid'
          ? `They will owe ${paise} more again.`
          : `They will owe ${paise} less.`}
      </p>
      <Why usual={WHY} onChange={setReason} />
      <Problem text={problem} />
    </Dialog>
  );
}
