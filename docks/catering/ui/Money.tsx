import { readRupees, rupees } from '@flicker/dock-sdk/counter';
import { businessDate } from '@flicker/money';
import { Button, Field, Sheet, useToast } from '@flicker/ui';
import { useState } from 'react';
import { Hint, Pick, post, Problem, useWork } from './common';
import {
  UNDO_LIST,
  WAY_LIST,
  wayText,
  type EventView,
  type PaymentView,
  type UndoReason,
  type Way,
} from './model';

interface Closing {
  readonly onClose: () => void;
  readonly onDone: () => void;
}

/** Writes down money that changed hands already. Nothing is charged from here. */
export function PaymentSheet({
  event,
  kind,
  onClose,
  onDone,
}: Closing & { event: EventView; kind: 'payment' | 'refund' }) {
  const isRefund = kind === 'refund';
  const most = isRefund ? event.paidPaise : event.leftPaise;
  const today = businessDate(new Date());
  const [id] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState('');
  const [way, setWay] = useState<Way>();
  const [day, setDay] = useState(today);
  const toast = useToast();
  const { run, busy, problem } = useWork();
  const amountPaise = readRupees(amount);
  const isTooMuch = amountPaise !== undefined && amountPaise > most;
  const save = () =>
    run(async () => {
      await post(`/events/${event.id}/payments`, { id, kind, amountPaise, way, day });
      toast(isRefund ? 'Noted as given back' : 'Payment noted');
      onDone();
    });
  return (
    <Sheet open onClose={onClose} title={isRefund ? 'Give money back' : 'Note a payment'}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Hint>
          {isRefund
            ? 'Give it back yourself, then write it down here.'
            : 'For money that you have received. Nothing is charged from here.'}
        </Hint>
        <Field
          label="Amount"
          prefix="₹"
          inputMode="decimal"
          autoComplete="off"
          hint={`At most ${rupees(most)}`}
          error={isTooMuch ? `That is more than ${rupees(most)}` : undefined}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <Pick label="Paid by" value={way} options={WAY_LIST} onChange={setWay} />
        {way === 'cash' && (
          <Hint>
            {day === today
              ? 'If Payments and Shifts are on, the drawer counts it by itself. Do not add it there again.'
              : 'It is not added to the drawer of today, because it moved on another day.'}
          </Hint>
        )}
        <Field
          label="Day"
          type="date"
          max={today}
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
        <Problem text={problem} />
        <Button
          type="submit"
          busy={busy}
          disabled={!amountPaise || isTooMuch || way === undefined || day === '' || day > today}
        >
          {amountPaise
            ? `${rupees(amountPaise)} ${isRefund ? 'given back' : 'received'}`
            : isRefund
              ? 'Given back'
              : 'Received'}
        </Button>
      </form>
    </Sheet>
  );
}

/** A wrong entry stays in the list with the reason, and counts for nothing. */
export function UndoSheet({
  eventId,
  payment,
  onClose,
  onDone,
}: Closing & { eventId: string; payment: PaymentView }) {
  const [id] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState<UndoReason>();
  const { run, busy, problem } = useWork();
  const save = () =>
    run(async () => {
      await post(`/events/${eventId}/payments/${payment.id}/undo`, { id, reason });
      onDone();
    });
  return (
    <Sheet open onClose={onClose} title="Wrong entry?">
      <div className="flex flex-col gap-4">
        <p>
          {rupees(payment.amountPaise)} by {wayText(payment.way).toLowerCase()} stays in the list
          and does not count any more.
        </p>
        <Pick label="Reason" value={reason} options={UNDO_LIST} onChange={setReason} />
        <Problem text={problem} />
        <Button busy={busy} disabled={reason === undefined} onClick={() => void save()}>
          Take it back
        </Button>
      </div>
    </Sheet>
  );
}
