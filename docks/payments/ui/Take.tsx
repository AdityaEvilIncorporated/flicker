import { callServer, isNoAnswer, useDevice, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Field, QrDisplay, Sheet, useToast } from '@flicker/ui';
import { useRef, useState } from 'react';
import type { Method, OfflinePayment } from '../offline-bodies';
import { ANSWER_MS, Hint, Pick, Problem, problemText, refusalOf, useWork } from './common';
import {
  likelyCash,
  METHODS,
  PAYMENTS_PATH,
  readRupees,
  rupees,
  TAKE,
  upiLink,
  type BillMoney,
} from './model';

export interface Asked {
  readonly duePaise: number;
  /** The parts nobody has paid yet. Empty for a bill that is not split. */
  readonly shares: readonly { readonly index: number; readonly paise: number }[];
}

/** Takes one payment: how, how much, and for cash the change. */
export function Take({
  billId,
  number,
  payee,
  asked,
  unsent,
  onClose,
  onSaved,
}: {
  billId: string;
  number: string;
  /** The restaurant, as it is on the bill. */
  payee: string;
  asked: Asked;
  /** The bill or a payment on it is on this device only, so this one has to follow it. */
  unsent: boolean;
  onClose: () => void;
  onSaved: (bill?: BillMoney) => void;
}) {
  const { duePaise, shares } = asked;
  const device = useDevice();
  const toast = useToast();
  const { run, busy } = useWork();
  const [method, setMethod] = useState<Method>();
  const [part, setPart] = useState(shares[0] ? String(shares[0].index) : 'all');
  const [typed, setTyped] = useState('');
  const [given, setGiven] = useState<number>();
  const [otherCash, setOtherCash] = useState('');
  const [last4, setLast4] = useState('');
  const [problem, setProblem] = useState<string>();
  /** The same payment keeps its id when it is tried again, so it counts once. */
  const tried = useRef<{ key: string; id: string }>(undefined);

  const share = shares.find((s) => String(s.index) === part);
  const amount = share?.paise ?? (part === 'all' ? duePaise : readRupees(typed));
  const isAmount = amount !== undefined && amount > 0 && amount <= duePaise;
  const cash = otherCash === '' ? given : readRupees(otherCash);
  const change = isAmount && cash !== undefined ? cash - amount : undefined;
  const cashWrong = method === 'cash' && otherCash !== '' && (change === undefined || change < 0);
  const cardWrong = method === 'card' && last4 !== '' && !/^\d{4}$/.test(last4);
  const ok = isAmount && method !== undefined && !cashWrong && !cardWrong;

  const save = () =>
    run(
      async () => {
        if (!ok || !device) return;
        setProblem(undefined);
        const body: OfflinePayment = {
          ...{ billId, method, amountPaise: amount },
          tenderedPaise: method === 'cash' && cash !== undefined && cash >= amount ? cash : null,
          reference: method === 'card' && last4 !== '' ? last4 : null,
          shareIndex: share?.index ?? null,
        };
        const key = JSON.stringify(body);
        const id = tried.current?.key === key ? tried.current.id : crypto.randomUUID();
        tried.current = { key, id };
        if (device.online() && !unsent) {
          try {
            const { bill } = await callServer<{ bill: BillMoney }>(`${PAYMENTS_PATH}/payments`, {
              method: 'POST',
              recordId: id,
              timeoutMs: ANSWER_MS,
              body: { ...body, duePaise, more: false },
            });
            toast(`${rupees(amount)} taken`);
            return onSaved(bill);
          } catch (error) {
            if (!isNoAnswer(error)) throw error;
          }
        }
        await device.save(TAKE, body, id);
        toast(`${rupees(amount)} taken. It is sent when the internet is back.`);
        onSaved();
      },
      (error) => {
        setProblem(problemText(error));
        // The amounts here are old now.
        if (refusalOf(error) === 'due_changed') onSaved();
      },
    );

  const parts: [string, string][] = [
    ...shares.map((s): [string, string] => [
      String(s.index),
      `Person ${s.index + 1}, ${rupees(s.paise)}`,
    ]),
    ['all', `All ${rupees(duePaise)}`],
    ['part', 'Another amount'],
  ];
  return (
    <Sheet
      open
      onClose={onClose}
      title={`${rupees(duePaise)} to pay`}
      actions={
        <Button
          block
          shortcut="Control+Enter"
          busy={busy}
          disabled={!ok}
          onClick={() => void save()}
        >
          {method === undefined
            ? 'Choose how it is paid'
            : !isAmount
              ? 'Enter the amount'
              : method === 'upi'
                ? `${rupees(amount)} has arrived`
                : `Take ${rupees(amount)}`}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Pick label="How much" value={part} options={parts} onChange={setPart} />
        {part === 'part' && (
          <Field
            label="Amount"
            prefix="₹"
            inputMode="decimal"
            autoComplete="off"
            maxLength={12}
            value={typed}
            error={
              typed !== '' && !isAmount
                ? amount !== undefined && amount > duePaise
                  ? `Only ${rupees(duePaise)} is to pay.`
                  : 'Check the amount'
                : undefined
            }
            onChange={(e) => setTyped(e.target.value)}
          />
        )}
        <Pick label="Paid by" value={method} options={METHODS} onChange={setMethod} />
        {method === 'cash' && isAmount && (
          <>
            <Pick
              label="Cash from the guest"
              value={otherCash === '' && given !== undefined ? String(given) : undefined}
              options={likelyCash(amount).map((paise): [string, string, string?] =>
                paise === amount ? [String(paise), 'Exact', 'e'] : [String(paise), rupees(paise)],
              )}
              onChange={(paise) => {
                setGiven(Number(paise));
                setOtherCash('');
              }}
            />
            <Field
              label="Other amount given"
              prefix="₹"
              inputMode="decimal"
              autoComplete="off"
              maxLength={12}
              value={otherCash}
              error={cashWrong ? `That is less than ${rupees(amount)}.` : undefined}
              onChange={(e) => setOtherCash(e.target.value)}
            />
            {change !== undefined && change > 0 && (
              <p role="status" className="text-headline">
                Give back {rupees(change)}
              </p>
            )}
          </>
        )}
        {method === 'upi' && isAmount && <UpiCode paise={amount} number={number} payee={payee} />}
        {method === 'card' && (
          <Field
            label="Last 4 digits of the card (if you want)"
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            value={last4}
            error={cardWrong && last4.length === 4 ? 'Four digits' : undefined}
            onChange={(e) => setLast4(e.target.value)}
          />
        )}
        <Problem text={problem} />
      </div>
    </Sheet>
  );
}

function UpiCode({ paise, number, payee }: { paise: number; number: string; payee: string }) {
  const { data, error } = useServer<{ upiId: string | null }>(`${PAYMENTS_PATH}/settings`, {
    keep: true,
  });
  const { can } = useSignedIn();
  const upiId = data?.upiId ?? null;
  if (!data && !error) return null;
  if (upiId === null) {
    return (
      <Hint>
        Take it on your own UPI app or code.{' '}
        {can('subscription.manage') ? (
          <a href="#/d/payments/upi" className="text-primary underline">
            Add your UPI ID
          </a>
        ) : (
          'The owner can add a UPI ID'
        )}{' '}
        to show a code with the amount here.
      </Hint>
    );
  }
  return (
    <>
      <QrDisplay
        value={upiLink({ upiId, name: payee }, paise, number)}
        label={`UPI code for ${rupees(paise)}`}
      />
      <p className="text-center text-label break-all">{upiId}</p>
      <Hint>Check on your own phone or speaker that the money came. This page cannot see it.</Hint>
    </>
  );
}
