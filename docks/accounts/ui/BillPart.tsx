import { useOnline, useServer, useSignedIn, type PartProps } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Select, Sheet, useToast } from '@flicker/ui';
import { useState } from 'react';
import type { BillOnAccount } from '../figures';
import {
  AllowMore,
  Hint,
  LIST,
  post,
  Problem,
  problemText,
  refusalOf,
  ROW,
  RupeeField,
  useRecordId,
  useWork,
} from './common';
import { ACCOUNTS_PATH, customerHref, readRupees, rupees } from './model';

interface Room {
  readonly customers: readonly {
    readonly customerId: string;
    readonly name: string;
    readonly roomPaise: number;
  }[];
}

/** On a bill: whose account it is on, and putting it on one. Nothing shows where nobody pays later. */
export default function BillPart({ context, canChange }: PartProps) {
  const { billId, unsent } = context;
  // The server does not know this one yet, so it cannot be on an account.
  if (!billId || unsent === 'yes') return null;
  return <OnAccount billId={billId} canChange={canChange} />;
}

function OnAccount({ billId, canChange }: { billId: string; canChange: boolean }) {
  const state = useServer<{ bill: BillOnAccount }>(`${ACCOUNTS_PATH}/bills/${billId}`, {
    live: true,
  });
  const room = useServer<Room>(`${ACCOUNTS_PATH}/room`, { live: true });
  const { can, canFinish } = useSignedIn();
  const online = useOnline();
  const [asking, setAsking] = useState(false);
  const [off, setOff] = useState<BillOnAccount['on'][number]>();
  const bill = state.data?.bill;
  if (bill === undefined) return null;
  const mayPut = canChange && bill.duePaise > 0 && !bill.isVoid && !!room.data?.customers.length;
  if (bill.on.length === 0 && !mayPut) return null;
  const done = () => {
    setAsking(false);
    setOff(undefined);
    state.reload();
    room.reload();
  };
  const mayManage = can('accounts.manage');
  return (
    <section aria-label="On account" className="flex flex-col gap-3">
      {bill.on.length > 0 && (
        <ul aria-label="Paid later by" className={LIST}>
          {bill.on.map((one) => (
            <li key={one.customerId} className={ROW}>
              <span className="min-w-0 grow">
                <span className="block text-label-lg break-words">
                  {mayManage ? (
                    <a href={customerHref(one.customerId)} className="underline underline-offset-4">
                      {one.name ?? 'Deleted customer'}
                    </a>
                  ) : (
                    (one.name ?? 'Deleted customer')
                  )}
                </span>
                <span className="block text-caption text-on-surface-variant">
                  pays {rupees(one.paise)} later
                </span>
              </span>
              {mayManage && canFinish('accounts') && online && (
                <Button
                  look="quiet"
                  aria-label={`Take off the account of ${one.name ?? 'the deleted customer'}`}
                  onClick={() => setOff(one)}
                >
                  Take off
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {mayPut && (
        <Button
          block
          look="secondary"
          disabled={!online}
          onClick={() => {
            // A payment since would change what is left.
            state.reload();
            setAsking(true);
          }}
        >
          Put on a customer’s account
        </Button>
      )}
      {asking && room.data && (
        <Put
          key={bill.duePaise}
          {...{ bill, room: room.data, done, onClose: () => setAsking(false) }}
        />
      )}
      {off && <TakeOff {...{ bill, one: off, done, onClose: () => setOff(undefined) }} />}
    </section>
  );
}

function Put({
  bill: { billId, duePaise },
  room: { customers },
  done,
  onClose,
}: {
  bill: BillOnAccount;
  room: Room;
  done: () => void;
  onClose: () => void;
}) {
  const [customerId, setCustomerId] = useState('');
  const [amount, setAmount] = useState(String(duePaise / 100));
  const [isAbove, setIsAbove] = useState(false);
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const toast = useToast();
  const { run, busy } = useWork();
  const chosen = customers.find((one) => one.customerId === customerId);
  const amountPaise = readRupees(amount);
  const isTooMuch = amountPaise !== undefined && amountPaise > duePaise;
  const what = { customerId, amountPaise: amountPaise ?? 0, duePaise };
  const save = (approvalId: string | null) =>
    run(
      async () => {
        setProblem(undefined);
        // The same id with the PIN as without it: the manager allows this very entry.
        await post(`/bills/${billId}/charge`, recordId(what), { ...what, approvalId });
        toast(`${rupees(what.amountPaise)} is on the account of ${chosen?.name}`);
        done();
      },
      (error) => {
        if (refusalOf(error) === 'needs_approval' && approvalId === null) setIsAbove(true);
        else setProblem(problemText(error));
      },
    );
  return (
    <Sheet
      open
      onClose={onClose}
      title="Put on an account"
      actions={
        isAbove ? undefined : (
          <Button
            block
            busy={busy}
            disabled={chosen === undefined || !amountPaise || isTooMuch}
            onClick={() => void save(null)}
          >
            {chosen === undefined ? 'Choose a customer' : `${chosen.name} pays later`}
          </Button>
        )
      }
    >
      {isAbove ? (
        <div className="flex flex-col gap-3">
          <AllowMore
            recordId={recordId(what)}
            amountPaise={what.amountPaise}
            busy={busy}
            onAllowed={(approvalId) => void save(approvalId)}
          />
          <Button look="quiet" onClick={() => setIsAbove(false)}>
            Change the amount
          </Button>
          <Problem text={problem} />
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Select
            label="Customer"
            value={customerId}
            options={[
              { value: '', label: 'Choose' },
              ...customers.map((one) => ({ value: one.customerId, label: one.name })),
            ]}
            onChange={setCustomerId}
          />
          <RupeeField
            label="Amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            error={isTooMuch ? `${rupees(duePaise)} is left to pay.` : undefined}
          />
          {chosen && (
            <Hint>
              {chosen.roomPaise === 0
                ? `${chosen.name} is at the limit.`
                : `${chosen.name} can still owe ${rupees(chosen.roomPaise)}.`}
              {(amountPaise ?? 0) > chosen.roomPaise && ' More than that needs a manager.'}
            </Hint>
          )}
          <Problem text={problem} />
        </div>
      )}
    </Sheet>
  );
}

function TakeOff({
  bill: { billId },
  one: { customerId, name, paise },
  done,
  onClose,
}: {
  bill: BillOnAccount;
  one: BillOnAccount['on'][number];
  done: () => void;
  onClose: () => void;
}) {
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const { run, busy } = useWork();
  const takeOff = () =>
    run(
      async () => {
        setProblem(undefined);
        await post(`/bills/${billId}/take-off`, recordId({ customerId }), { customerId });
        done();
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title="Take it off the account?"
      actions={
        <>
          <Button look="secondary" onClick={onClose}>
            Keep it
          </Button>
          <Button look="danger" busy={busy} onClick={() => void takeOff()}>
            Take off
          </Button>
        </>
      }
    >
      <p>
        {name ?? 'The customer'} will owe {rupees(paise)} less, and the bill is to pay again.
      </p>
      <Problem text={problem} />
    </Dialog>
  );
}
