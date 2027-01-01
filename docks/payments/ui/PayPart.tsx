import {
  callServer,
  useDevice,
  useDeviceRecords,
  useOnline,
  useServer,
  useSignedIn,
  type PartProps,
} from '@flicker/dock-sdk/ui';
import { Button, Chip, Sheet, useToast } from '@flicker/ui';
import { useEffect, useRef, useState } from 'react';
import type { Method } from '../offline-bodies';
import { BillClaims } from './Claims';
import { ANSWER_MS, CARD, Hint, Pick, Problem, problemText, ROW, useWork } from './common';
import { TakeBack } from './TakeBack';
import {
  clockText,
  METHOD,
  METHODS,
  openShares,
  PAYMENTS_PATH,
  rupees,
  shownMoney,
  type BillMoney,
  type Payment,
} from './model';
import { Take, type Asked } from './Take';

function readShares(text: string | undefined): number[] {
  try {
    return JSON.parse(text ?? '[]') as number[];
  } catch {
    return [];
  }
}

/**
 * On a bill: what is paid, what is not, and taking it. Billing holds the place and says what there is
 * to pay, so it also works for a bill that is on this device only.
 */
export default function PayPart({ context }: PartProps) {
  const billId = context['billId'] ?? '';
  const path = `${PAYMENTS_PATH}/bills/${billId}`;
  const billUnsent = context['unsent'] === 'yes';
  const { data, error, loadedAt, reload } = useServer<{ bill: BillMoney }>(path, {
    live: true,
    keep: true,
  });
  const { can, canFinish } = useSignedIn();
  const online = useOnline();
  const device = useDevice();
  const records = useDeviceRecords();
  const [asked, setAsked] = useState<Asked>();
  const [back, setBack] = useState<Payment>();
  const [giving, setGiving] = useState(false);
  const count = records?.length;
  const before = useRef(count);
  useEffect(() => {
    // A record that was here has just been sent, so the server knows more than it said.
    if (count !== undefined && before.current !== undefined && count < before.current) reload();
    before.current = count;
  }, [count, reload]);

  if (!records || (!data && !error && !billUnsent && online)) return null;
  const owed = Number(context['owedPaise'] ?? 0);
  const shown = shownMoney(billId, owed, data?.bill, records);
  const { payments, duePaise, overPaise, accountPaise } = shown;
  const people = data?.bill.people ?? {};
  const isVoid = context['isVoid'] === 'yes';
  // Another bill counts instead of this one, and has them.
  const claims = data?.bill.billId === billId ? (data.bill.claims ?? []) : [];
  if (isVoid && overPaise === 0 && claims.length === 0) return null;
  const unsent = billUnsent || payments.some((p) => p.unsent);
  const mayTake = can('payments.collect') && canFinish('payments');

  return (
    <section aria-label="Payment" className="flex flex-col gap-3">
      {online && (
        <BillClaims
          claims={claims}
          duePaise={duePaise}
          isVoid={isVoid}
          mayAnswer={mayTake && device !== undefined && !unsent}
          onDone={() => reload()}
        />
      )}
      {payments.length > 0 && (
        <ul aria-label="Payments" className={CARD}>
          {payments.map((p) => (
            <li key={p.id} className={ROW}>
              <span className="min-w-0 grow">
                <span className={`block text-label-lg ${p.reversed ? 'line-through' : ''}`}>
                  {METHOD[p.method]} {rupees(p.amountPaise)}
                </span>
                <span className="block text-caption text-on-surface-variant">
                  {p.reversed
                    ? `Taken back: ${p.reversed.reason}`
                    : [
                        clockText(p.at),
                        people[p.staffId],
                        p.shareIndex !== null && `Person ${p.shareIndex + 1}`,
                        p.reference !== null && p.method === 'card' && `Card ${p.reference}`,
                      ]
                        .filter(Boolean)
                        .join(', ')}
                </span>
              </span>
              {p.unsent && <Chip status="queued" label="Not sent" />}
              {!p.reversed && !p.unsent && mayTake && online && (
                <Button
                  look="quiet"
                  aria-label={`Take back ${METHOD[p.method]} ${rupees(p.amountPaise)}`}
                  onClick={() => setBack(p)}
                >
                  Take back
                </Button>
              )}
            </li>
          ))}
          {data?.bill.returns.map((r) => (
            <li key={r.id} className={ROW}>
              <span className="grow">Given back by {METHOD[r.method]}</span>
              <span>{rupees(r.amountPaise)}</span>
            </li>
          ))}
        </ul>
      )}
      {accountPaise > 0 && !isVoid && <Hint>{rupees(accountPaise)} needs no payment now.</Hint>}
      {duePaise === 0 && overPaise === 0 && accountPaise === 0 && !isVoid && (
        <p>
          <Chip status="paid" label="Paid" />
        </p>
      )}
      {duePaise > 0 && !online && !data && !billUnsent && (
        <Hint>No internet. A payment that another device took does not show here.</Hint>
      )}
      {duePaise > 0 && mayTake && device && (
        <Button
          block
          shortcut="p"
          onClick={() =>
            setAsked({ duePaise, shares: openShares(readShares(context['shares']), payments) })
          }
        >
          Take payment, {rupees(duePaise)}
        </Button>
      )}
      {duePaise > 0 && !(mayTake && device) && (
        <Hint>
          {rupees(duePaise)} to pay.
          {mayTake && ' Money is taken on a shared device of the restaurant.'}
        </Hint>
      )}
      {overPaise > 0 && (
        <div className="flex flex-col gap-2 rounded bg-secondary-container p-3 text-on-secondary-container">
          <p>The guest paid {rupees(overPaise)} too much.</p>
          {can('payments.record') && canFinish('payments') && device && !unsent && online && (
            <Button look="secondary" onClick={() => setGiving(true)}>
              Give back {rupees(overPaise)}
            </Button>
          )}
        </div>
      )}
      {asked && (
        <Take
          key={loadedAt}
          billId={billId}
          number={context['number'] ?? ''}
          payee={context['payee'] ?? ''}
          asked={asked}
          unsent={unsent}
          onClose={() => setAsked(undefined)}
          onSaved={() => {
            setAsked(undefined);
            reload();
          }}
        />
      )}
      {back && (
        <TakeBack
          payment={back}
          onClose={() => setBack(undefined)}
          onDone={() => {
            setBack(undefined);
            reload();
          }}
        />
      )}
      {giving && (
        <GiveBack
          billId={billId}
          paise={overPaise}
          onClose={() => setGiving(false)}
          onDone={() => {
            setGiving(false);
            reload();
          }}
        />
      )}
    </section>
  );
}

function GiveBack({
  billId,
  paise,
  onClose,
  onDone,
}: {
  billId: string;
  paise: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const { run, busy } = useWork();
  const [method, setMethod] = useState<Method>();
  const [problem, setProblem] = useState<string>();
  const [amount] = useState(paise);
  const id = useRef(crypto.randomUUID());
  const save = () =>
    run(
      async () => {
        await callServer(`${PAYMENTS_PATH}/bills/${billId}/returns`, {
          ...{ method: 'POST', recordId: id.current, timeoutMs: ANSWER_MS },
          body: { method, amountPaise: amount },
        });
        toast(`${rupees(amount)} given back`);
        onDone();
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Give back ${rupees(amount)}`}
      actions={
        <Button block busy={busy} disabled={method === undefined} onClick={() => void save()}>
          {method === undefined ? 'Choose how' : 'I gave it back'}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Pick
          label="Given back by"
          value={method}
          options={METHODS}
          onChange={(to) => {
            setMethod(to);
            // Another way to pay is another record.
            id.current = crypto.randomUUID();
          }}
        />
        <Hint>This only writes it down. Hand over the cash, or send it back yourself.</Hint>
        <Problem text={problem} />
      </div>
    </Sheet>
  );
}
