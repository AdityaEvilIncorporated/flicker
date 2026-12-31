import { callServer, isNoAnswer, useDevice, useOnline, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Field, Stepper, useToast } from '@flicker/ui';
import { useRef, useState } from 'react';
import {
  ANSWER_MS,
  CARD,
  Header,
  Hint,
  OfflineNote,
  openInstead,
  Pair,
  Pick,
  Problem,
  problemText,
  ROW,
  useWork,
  Waiting,
} from './common';
import { useBill } from './data';
import { approve, ManagerPin, PinRefused, type Manager } from './ManagerPin';
import { keepBills } from './kept';
import {
  billHref,
  BILLING_PATH,
  exact,
  lineText,
  readRupees,
  rupees,
  shortNumber,
  type Bill,
} from './model';
import { forPieces, refundableLines, refundOf } from './refund';
import { useWhy } from './WhyField';

/** Voids and refunds: with internet, a reason, and a manager's yes. */

function useGiveBack(billId: string, action: 'bills.void' | 'payments.reverse', done: string) {
  const { can } = useSignedIn();
  const device = useDevice();
  const toast = useToast();
  const { run, busy } = useWork();
  const [problem, setProblem] = useState<string>();
  const [pinError, setPinError] = useState<string>();
  /** The same try keeps its id and its approval, so that it happens once. */
  const [tried, setTried] = useState<() => Promise<{ bill: Bill }>>();
  const changeId = useRef(crypto.randomUUID());

  const send = (
    path: string,
    body: object,
    about: { recordId?: string; amountPaise: number },
    manager?: Manager,
  ) =>
    run(
      async () => {
        setProblem(undefined);
        setPinError(undefined);
        const recordId = changeId.current;
        const approvalId = manager ? await approve(manager, { action, recordId, ...about }) : null;
        const post = () =>
          callServer<{ bill: Bill }>(`${BILLING_PATH}/bills/${billId}/${path}`, {
            method: 'POST',
            recordId,
            timeoutMs: ANSWER_MS,
            body: { ...body, approvalId },
          });
        await finish(post);
      },
      (error) => fail(error),
    );
  const finish = async (post: () => Promise<{ bill: Bill }>) => {
    try {
      const { bill } = await post();
      await keepBills(device, [bill]);
    } catch (error) {
      if (isNoAnswer(error)) setTried(() => post);
      throw error;
    }
    toast(done);
    openInstead(billHref(billId));
  };
  const fail = (error: unknown) => {
    if (error instanceof PinRefused) return setPinError(error.message);
    setProblem(problemText(error));
    if (!isNoAnswer(error)) {
      setTried(undefined);
      changeId.current = crypto.randomUUID();
    }
  };
  const again = tried && (() => run(() => finish(tried), fail));
  return { needsPin: !can(action), send, again, busy, problem, pinError };
}

function NotNow({ billId, title }: { billId: string; title: string }) {
  return (
    <>
      <Header back={billHref(billId)} title={title} />
      <OfflineNote>This needs the internet.</OfflineNote>
    </>
  );
}

function Again({ again, busy }: { again: () => void; busy: boolean }) {
  return (
    <Button busy={busy} onClick={again}>
      Try again
    </Button>
  );
}

const VOID_REASONS = ['Billed by mistake', 'Wrong table', 'Guest left', 'Entered twice'];

export function VoidPage({ billId }: { billId: string }) {
  const { bill, error, reload } = useBill(billId);
  const online = useOnline();
  const { why, field } = useWhy('Reason', VOID_REASONS);
  const { needsPin, send, again, busy, problem, pinError } = useGiveBack(
    billId,
    'bills.void',
    'Bill voided',
  );
  if (!bill) return <Waiting error={error} reload={reload} what="the bill" />;
  if (!online && !again) return <NotNow billId={billId} title="Void bill" />;
  const { totalPaise } = bill;
  const about = { recordId: billId, amountPaise: totalPaise };
  const go = (manager?: Manager) => void send('void', { reason: why }, about, manager);
  return (
    <>
      <Header back={billHref(billId)} title="Void bill" />
      <div className="rounded-md border border-error bg-error-container p-3 text-on-error-container">
        <p className="text-title">
          Void {shortNumber(bill.number)} ({rupees(totalPaise)})
        </p>
        <p>
          {bill.label && `${bill.label}. `}The number stays in your records. This cannot be undone.
        </p>
      </div>
      <Problem text={problem} />
      {again ? (
        <Again again={() => void again()} busy={busy} />
      ) : (
        <>
          {field}
          {needsPin ? (
            <ManagerPin
              action="bills.void"
              error={pinError}
              disabled={busy || why === ''}
              onPin={go}
            />
          ) : (
            <Button look="danger" busy={busy} disabled={why === ''} onClick={() => go()}>
              Void bill
            </Button>
          )}
        </>
      )}
    </>
  );
}

const REFUND_REASONS = ['Dish was not good', 'Dish did not come', 'Paid twice', 'Guest left early'];

export function RefundPage({ billId }: { billId: string }) {
  const { bill, error, reload } = useBill(billId);
  const online = useOnline();
  const [how, setHow] = useState<'all' | 'items' | 'part'>('all');
  const [chosen, setChosen] = useState<ReadonlyMap<number, number>>(new Map());
  const [text, setText] = useState('');
  const { why, field } = useWhy('Reason', REFUND_REASONS);
  const { needsPin, send, again, busy, problem, pinError } = useGiveBack(
    billId,
    'payments.reverse',
    'Refund saved',
  );
  if (!bill) return <Waiting error={error} reload={reload} what="the bill" />;
  if (!online && !again) return <NotNow billId={billId} title="Refund" />;
  const left = bill.payablePaise - bill.refundedPaise;
  // Only where a credit note says what the refund is for.
  const byItem = bill.regime === 'regular';
  const items = refundOf(bill, chosen);
  const amount =
    how === 'all' ? left : how === 'items' ? items.amountPaise : (readRupees(text) ?? 0);
  const lines = how === 'items' ? items.lines : null;
  const tooMuch = amount > left;
  const isAmount = amount > 0 && !tooMuch;
  // The approval names this refund's own id, which `useGiveBack` puts in.
  const go = (manager?: Manager) =>
    void send(
      'refunds',
      { amountPaise: amount, reason: why, lines },
      { amountPaise: amount },
      manager,
    );
  const ok = isAmount && why !== '';
  return (
    <>
      <Header back={billHref(billId)} title="Refund" />
      <div className={CARD}>
        <div className={ROW}>
          <span className="min-w-0 grow">
            <span className="block text-label-lg">{shortNumber(bill.number)}</span>
            {bill.label && (
              <span className="block text-caption text-on-surface-variant">{bill.label}</span>
            )}
          </span>
          <span className="text-label-lg">{rupees(bill.payablePaise)}</span>
        </div>
        {bill.refundedPaise > 0 && (
          <div className="p-3">
            <Pair name="Refunded before" value={rupees(bill.refundedPaise)} />
          </div>
        )}
      </div>
      <Problem text={problem} />
      {again ? (
        <Again again={() => void again()} busy={busy} />
      ) : (
        <>
          <Pick
            label="How much"
            value={how}
            options={[
              ['all', `All ${rupees(left)}`],
              ...(byItem ? ([['items', 'Items']] as const) : []),
              ['part', byItem ? 'Amount' : 'Part of it'],
            ]}
            onChange={setHow}
          />
          {how === 'items' && (
            <>
              <ItemsBack bill={bill} chosen={chosen} onChange={setChosen} />
              {tooMuch && <Problem text={`Only ${rupees(left)} is left on the bill.`} />}
            </>
          )}
          {how === 'part' && (
            <Field
              label="Amount"
              prefix="₹"
              inputMode="decimal"
              autoComplete="off"
              maxLength={12}
              value={text}
              error={
                text !== '' && !isAmount
                  ? tooMuch
                    ? `At most ${rupees(left)} is left on the bill.`
                    : 'Check the amount'
                  : undefined
              }
              onChange={(e) => setText(e.target.value)}
            />
          )}
          {field}
          <Hint>
            {byItem
              ? 'This saves the refund and makes a credit note. Give the money back yourself.'
              : 'This records the refund. Give the money back yourself.'}
          </Hint>
          {needsPin ? (
            <ManagerPin
              // Another amount needs the PIN again.
              key={amount}
              action="payments.reverse"
              error={pinError}
              disabled={busy || !ok}
              onPin={go}
            />
          ) : (
            <Button look="danger" busy={busy} disabled={!ok} onClick={() => go()}>
              Refund {isAmount ? rupees(amount) : ''}
            </Button>
          )}
        </>
      )}
    </>
  );
}

/** How many of each item go back. The price is what the guest paid for it, with tax. */
function ItemsBack({
  bill,
  chosen,
  onChange,
}: {
  bill: Bill;
  chosen: ReadonlyMap<number, number>;
  onChange: (chosen: ReadonlyMap<number, number>) => void;
}) {
  return (
    <ul aria-label="Items to refund" className={CARD}>
      {refundableLines(bill).map((row) => {
        const line = bill.lines.find((l) => l.position === row.position);
        if (!line) return null;
        const count = chosen.get(row.position) ?? 0;
        const set = (next: number) => () => onChange(new Map(chosen).set(row.position, next));
        const name = lineText(line);
        return (
          <li key={row.position} className={ROW}>
            <span className="min-w-0 grow">
              <span className="block break-words text-label-lg">{name}</span>
              <span className="block text-caption text-on-surface-variant">
                {row.most === 0
                  ? row.wholePaise === 0
                    ? 'Free'
                    : 'Refunded'
                  : count > 0
                    ? `${exact(forPieces(row, count))} back`
                    : `${exact(row.leftPaise)} with tax`}
              </span>
            </span>
            {row.most > 0 && (
              <Stepper
                label={name}
                text={String(count)}
                less={count > 0 ? set(count - 1) : undefined}
                more={count < row.most ? set(count + 1) : undefined}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
