import { callServer, replacePage, useOnline, useServer } from '@flicker/dock-sdk/ui';
import {
  ANSWER_MS,
  CARD,
  NeedsInternet,
  Problem,
  readRupees,
  ROW,
  rupees,
  useWork,
} from '@flicker/dock-sdk/counter';
import { Button, Field, PageHeader } from '@flicker/ui';
import { useState } from 'react';
import { Choose } from './Choose';
import { guestHref, GUESTS, PATH, type MemberView, type Ready, type ShownPick } from './model';
import { REASONS } from './reasons';

/** Only where Billing is off: the bill is made elsewhere, and staff type its number and amount. */
export function TypedBill({ customerId }: { customerId: string }) {
  const online = useOnline();
  const { data: ready } = useServer<Ready>(`${PATH}/ready`);
  const { run, busy } = useWork(REASONS);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [reference, setReference] = useState('');
  const [amount, setAmount] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [pick, setPick] = useState<ShownPick>();
  const [problem, setProblem] = useState<string>();
  const subtotalPaise = readRupees(amount);
  const isAmount = subtotalPaise !== undefined && subtotalPaise > 0;

  const save = () =>
    void run(
      async () => {
        setProblem(undefined);
        const { guest } = await callServer<{ guest: MemberView }>(`${PATH}/visits`, {
          method: 'POST',
          timeoutMs: ANSWER_MS,
          body: { id, customerId, reference, subtotalPaise, pickId: pick?.pickId ?? null },
        });
        replacePage(guestHref(guest.memberId));
      },
      (words) => setProblem(words),
    );

  return (
    <>
      <PageHeader back={() => window.history.back()} title="Add a bill" />
      <NeedsInternet>No internet. Add the bill once it is back.</NeedsInternet>
      <Field
        label="Bill number"
        autoComplete="off"
        maxLength={30}
        value={reference}
        onChange={(e) => {
          setReference(e.target.value);
          setId(crypto.randomUUID());
        }}
      />
      <Field
        label="Amount before any offer"
        prefix="₹"
        inputMode="decimal"
        autoComplete="off"
        maxLength={12}
        value={amount}
        onChange={(e) => {
          setAmount(e.target.value);
          // An offer was for the other amount.
          setPick(undefined);
          setChoosing(false);
          setId(crypto.randomUUID());
        }}
      />
      {pick && isAmount ? (
        <>
          <div className={CARD}>
            <p className={`${ROW} justify-between`}>
              <span className="min-w-0 break-words">{pick.name}</span>
              <span className="shrink-0">−{rupees(pick.amountPaise)}</span>
            </p>
            <p className={`${ROW} justify-between text-title`}>
              <span>The guest pays</span>
              <span>{rupees(subtotalPaise - pick.amountPaise)}</span>
            </p>
          </div>
          <Button look="secondary" onClick={() => setPick(undefined)}>
            Remove the offer
          </Button>
        </>
      ) : choosing && isAmount ? (
        <Choose
          bill={{ subtotalPaise, orderIds: [], correctsBillId: null }}
          customerId={customerId}
          onPick={(next) => {
            setPick(next);
            setChoosing(false);
            setId(crypto.randomUUID());
          }}
        />
      ) : (
        <Button look="secondary" disabled={!online || !isAmount} onClick={() => setChoosing(true)}>
          Offer or points
        </Button>
      )}
      <Problem text={problem} />
      <Button busy={busy} disabled={!online || !isAmount || reference.trim() === ''} onClick={save}>
        Save the bill
      </Button>
      {ready?.toSell && (
        <Button
          look="quiet"
          onClick={() => (window.location.hash = `${GUESTS}/credit/${customerId}`)}
        >
          Only add prepaid credit
        </Button>
      )}
    </>
  );
}
