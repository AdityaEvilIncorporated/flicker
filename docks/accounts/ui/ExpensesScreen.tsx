import {
  callServer,
  fileAddress,
  leaveTo,
  useOnline,
  useServer,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Button, Dialog, Empty, Field, PageHeader, Sheet, useToast } from '@flicker/ui';
import { RECEIPT, shrinkPhoto } from '@flicker/ui/photo';
import { Camera } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  EXPENSE,
  EXPENSE_KINDS,
  PAID,
  PAID_BY,
  type Elsewhere,
  type Expense,
  type ExpenseKind,
  type Outside,
  type PaidBy,
} from '../figures';
import {
  Foot,
  Group,
  Line,
  LIST,
  MonthPicker,
  NeedsInternet,
  PAGE,
  Pick,
  post,
  Problem,
  problemText,
  RupeeField,
  SECOND,
  useRecordId,
  useWork,
  Waiting,
  Why,
} from './common';
import {
  ACCOUNTS_PATH,
  dayText,
  expensesHref,
  NEW_EXPENSE_HREF,
  readMonth,
  readRupees,
  rupees,
  thisMonth,
  today,
} from './model';

type Page = Outside & {
  readonly expenses: readonly Expense[];
  readonly total: number;
  readonly next: string | null;
};
const WHY = ['Typed twice', 'Wrong amount', 'Not paid after all'] as const;
const PHOTO_LONGEST = 1_600;

export default function ExpensesScreen({ canChange, canFinish, rest }: ScreenProps) {
  if (rest === 'new' && canChange) return <NewExpense />;
  return <List month={readMonth(rest)} canAdd={canChange} canTakeBack={canFinish} />;
}

function List({
  month,
  canAdd,
  canTakeBack,
}: {
  month: string;
  canAdd: boolean;
  canTakeBack: boolean;
}) {
  const path = `${ACCOUNTS_PATH}/expenses?month=${month}`;
  const loaded = useServer<Page>(path, { live: true, liveEveryMs: 5_000 });
  const { data, error, reload } = loaded;
  const [older, setOlder] = useState<readonly Expense[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [open, setOpen] = useState<Expense>();
  const { run, busy } = useWork();
  useEffect(() => {
    setOlder([]);
    setNext(data?.next ?? null);
  }, [data]);
  const more = () =>
    run(async () => {
      const page = await callServer<Page>(`${path}&after=${next}`);
      setOlder([...older, ...page.expenses]);
      setNext(page.next);
    });
  const isNothing = data && data.total === 0 && !data.petty?.length && !data.purchases?.length;
  return (
    <div className={PAGE}>
      <PageHeader title="Expenses" />
      <MonthPicker month={month} hrefOf={expensesHref} />
      {canAdd && (
        <div>
          <a href={NEW_EXPENSE_HREF} className={SECOND}>
            Add an expense
          </a>
        </div>
      )}
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : isNothing ? (
        <Empty title="Nothing spent this month">
          Rent, salaries and repairs belong here. Petty cash and purchases come in by themselves.
        </Empty>
      ) : (
        <>
          {data.total > 0 && (
            <ul aria-label="Expenses" className={LIST}>
              {[...data.expenses, ...older].map((one) => (
                <Line
                  key={one.id}
                  onClick={() => setOpen(one)}
                  name={EXPENSE[one.kind]}
                  under={[dayText(one.day), one.note, one.takenBack && 'taken back']
                    .filter(Boolean)
                    .join(', ')}
                  end={
                    <span className={one.takenBack ? 'font-normal line-through' : ''}>
                      {rupees(one.amountPaise)}
                    </span>
                  }
                />
              ))}
            </ul>
          )}
          {next !== null && (
            <Button look="secondary" busy={busy} onClick={() => void more()}>
              Show older
            </Button>
          )}
          <FromElsewhere title="Petty cash" note="Written down in Shifts." all={data.petty} />
          <FromElsewhere title="Purchases" note="Written down in Stock." all={data.purchases} />
        </>
      )}
      {open && (
        <Details
          expense={open}
          canTakeBack={canTakeBack}
          onClose={() => setOpen(undefined)}
          onTakenBack={() => {
            setOpen(undefined);
            reload();
          }}
        />
      )}
    </div>
  );
}

/** Read only: each is changed where it was written down. */
function FromElsewhere({
  title,
  note,
  all,
}: {
  title: string;
  note: string;
  all: readonly Elsewhere[] | null;
}) {
  if (!all?.length) return null;
  const sum = all.reduce((paise, one) => paise + one.amountPaise, 0);
  return (
    <Group title={title} end={rupees(sum)} note={note}>
      {all.map((one) => (
        <Line key={one.id} name={one.what} under={dayText(one.day)} end={rupees(one.amountPaise)} />
      ))}
    </Group>
  );
}

function Details({
  expense,
  canTakeBack,
  onClose,
  onTakenBack,
}: {
  expense: Expense;
  canTakeBack: boolean;
  onClose: () => void;
  onTakenBack: () => void;
}) {
  const { id, kind, amountPaise, takenBack, photoId } = expense;
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const takeBack = () =>
    run(
      async () => {
        if (reason === undefined) return;
        setProblem(undefined);
        await post(`/expenses/${id}/take-back`, recordId({ reason }), { reason });
        toast('Expense taken back');
        onTakenBack();
      },
      (error) => setProblem(problemText(error)),
    );
  if (asking) {
    return (
      <Dialog
        open
        onClose={() => setAsking(false)}
        title="Take this expense back?"
        actions={
          <>
            <Button look="secondary" onClick={() => setAsking(false)}>
              Keep it
            </Button>
            <Button look="danger" busy={busy} disabled={!reason} onClick={() => void takeBack()}>
              Take back
            </Button>
          </>
        }
      >
        <p>{rupees(amountPaise)} will not count any more. It stays on the list, crossed out.</p>
        <Why usual={WHY} onChange={setReason} />
        <Problem text={problem} />
      </Dialog>
    );
  }
  return (
    <Sheet open onClose={onClose} title={EXPENSE[kind]}>
      <div className="flex flex-col gap-4">
        <div>
          <p className="figure text-[2.5rem] leading-none">{rupees(amountPaise)}</p>
          <p className="mt-2 text-on-surface-variant">
            {dayText(expense.day)}, {PAID[expense.paidBy]}
            {expense.by !== null && `, written down by ${expense.by}`}
          </p>
          {expense.note !== null && <p className="break-words">{expense.note}</p>}
        </div>
        {takenBack && (
          <p className="rounded bg-secondary-container p-3 text-on-secondary-container">
            Taken back{takenBack.by !== null && ` by ${takenBack.by}`}: {takenBack.reason}
          </p>
        )}
        {photoId !== null && (
          <a
            href={fileAddress(`${ACCOUNTS_PATH}/photos/${photoId}`)}
            target="_blank"
            rel="noreferrer"
          >
            <img
              src={fileAddress(`${ACCOUNTS_PATH}/photos/${photoId}`)}
              alt="The receipt. Opens larger."
              className="max-h-96 w-full rounded object-contain"
            />
          </a>
        )}
        {canTakeBack && !takenBack && (
          <div>
            <Button look="secondary" disabled={!online} onClick={() => setAsking(true)}>
              Take back
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}

function NewExpense() {
  const [amount, setAmount] = useState('');
  const [kind, setKind] = useState<ExpenseKind>();
  const [paidBy, setPaidBy] = useState<PaidBy>();
  const [day, setDay] = useState(today);
  const [note, setNote] = useState('');
  const [photoId, setPhotoId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const amountPaise = readRupees(amount);
  const ready = !!amountPaise && kind !== undefined && paidBy !== undefined && day !== '';
  const save = () =>
    run(
      async () => {
        if (!ready) return;
        setProblem(undefined);
        const body = { day, kind, amountPaise, paidBy, note: note.trim() || null, photoId };
        await post('/expenses', recordId(body), body);
        toast(`${rupees(amountPaise)} saved`);
        leaveTo(expensesHref(day.slice(0, 7)));
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <div className={PAGE}>
      <PageHeader title="Add an expense" back={expensesHref(thisMonth())} />
      <RupeeField label="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <Pick
        label="For"
        value={kind}
        options={EXPENSE_KINDS.map((value) => ({ value, label: EXPENSE[value] }))}
        onChange={setKind}
      />
      <Pick
        label="Paid by"
        value={paidBy}
        options={PAID_BY.map((value) => ({ value, label: PAID[value] }))}
        onChange={setPaidBy}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Day"
          type="date"
          max={today()}
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
        <Field
          label="Note"
          placeholder="Optional"
          maxLength={120}
          autoComplete="off"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      <Receipt photoId={photoId} onChange={setPhotoId} />
      <Problem text={problem} />
      <NeedsInternet />
      <Foot>
        <Button block busy={busy} disabled={!ready || !online} onClick={() => void save()}>
          Save expense
        </Button>
      </Foot>
    </div>
  );
}

function Receipt({
  photoId,
  onChange,
}: {
  photoId: string | null;
  onChange: (id: string | null) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const online = useOnline();
  const { run, busy } = useWork();
  const [problem, setProblem] = useState<string>();
  const add = (picked: File) =>
    run(
      async () => {
        setProblem(undefined);
        const jpeg = await shrinkPhoto(picked, PHOTO_LONGEST, RECEIPT).catch(() => undefined);
        if (jpeg === undefined) {
          setProblem('That picture could not be opened. Try another.');
          return;
        }
        const { id } = await callServer<{ id: string }>(`${ACCOUNTS_PATH}/photos`, {
          ...{ method: 'POST', body: jpeg, recordId: crypto.randomUUID(), timeoutMs: 30_000 },
        });
        onChange(id);
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <section aria-label="Receipt" className="flex flex-col gap-2">
      <div className="panel flex items-center gap-3 p-3">
        <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded bg-surface-high">
          {photoId !== null ? (
            <img
              src={fileAddress(`${ACCOUNTS_PATH}/photos/${photoId}`)}
              alt="The receipt"
              className="size-full object-cover"
            />
          ) : (
            <Camera aria-hidden className="size-5 text-on-surface-variant" />
          )}
        </span>
        <span className="grow">Photo of the receipt</span>
        {photoId !== null && (
          <Button look="quiet" onClick={() => onChange(null)}>
            Remove
          </Button>
        )}
        <Button look="quiet" busy={busy} disabled={!online} onClick={() => file.current?.click()}>
          {photoId === null ? 'Add' : 'Change'}
        </Button>
        <input
          ref={file}
          type="file"
          accept="image/*"
          hidden
          aria-label="Photo file"
          onChange={(e) => {
            const picked = e.target.files?.[0];
            e.target.value = '';
            if (picked) void add(picked);
          }}
        />
      </div>
      <Problem text={problem} />
    </section>
  );
}
