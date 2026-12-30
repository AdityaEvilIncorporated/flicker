import { Button, Chip, Dialog, Field, TextArea, useToast } from '@flicker/ui';
import { useState } from 'react';
import { useChange, useLoad, wordsFor } from '../api';
import { Facts, Panel, Ready, Row, Rows } from '../parts';
import type { Account, OnlineOrder, Payment, RestaurantPay } from '../types';
import { autopayFacts, mayRefund, OnlineRows, Refund, refundText } from './Online';
import {
  count,
  day,
  dayAfter,
  daysAfter,
  monthEnd,
  paidFor,
  plainRupees,
  readAmount,
  rupees,
  today,
} from '../words';

/** Payments are recorded by hand. One that is missing makes paid features read-only by itself. */
export function Billing({
  id,
  mayRecord,
  mayExtend,
}: {
  id: string;
  mayRecord: boolean;
  mayExtend: boolean;
}) {
  const page = useLoad<Account>(`restaurants/${id}/billing`);
  const online = useLoad<RestaurantPay>(`restaurants/${id}/pay`);
  const [refund, setRefund] = useState<OnlineOrder>();
  const orders = online.data?.orders ?? [];
  const refundable = (paymentId: string) => orders.find((o) => o.id === paymentId && mayRefund(o));
  const [open, setOpen] = useState<{ correct?: Payment }>();
  const [extending, setExtending] = useState(false);
  const [starting, setStarting] = useState(false);
  return (
    <Ready from={page}>
      {(account) => (
        <div className="flex flex-col gap-4">
          <Panel>
            <Facts
              items={[
                ['A month', rupees(account.monthPaise)],
                ...(account.offeredPaise !== null
                  ? [
                      ['Not agreed yet', `${rupees(account.offeredPaise)} a month`] as [
                        string,
                        string,
                      ],
                    ]
                  : []),
                ...setupFacts(account),
                ['Paid until', account.paidUntil ? day(account.paidUntil) : 'Nothing paid yet'],
                [
                  'Due',
                  account.due
                    ? `${rupees(account.due.paise)}: ${dueFor(account.due)} from ${day(account.due.from)}`
                    : 'Nothing due',
                ],
                ...autopayFacts(online.data),
                ...(account.countdown
                  ? ([
                      [
                        'Read-only from',
                        account.countdown.readOnlyFrom
                          ? day(account.countdown.readOnlyFrom)
                          : 'Not before the owner was told',
                      ],
                      [
                        'Owner told',
                        account.countdown.toldOn
                          ? `${day(account.countdown.toldOn)}, by email`
                          : 'Not yet',
                      ],
                    ] as [string, string][])
                  : []),
              ]}
            />
          </Panel>
          {setupWaits(account) && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-outline-variant bg-surface-bright p-4">
              <p>The setup is paid and has not begun.</p>
              {mayRecord && (
                <Button look="secondary" onClick={() => setStarting(true)}>
                  Start setup
                </Button>
              )}
            </div>
          )}
          {(mayRecord || (mayExtend && account.countdown)) && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-3">
                {mayRecord && <Button onClick={() => setOpen({})}>Record payment</Button>}
                {mayExtend && account.countdown && (
                  <Button look="secondary" onClick={() => setExtending(true)}>
                    Give more days
                  </Button>
                )}
              </div>
              {account.countdown && (
                <p className="text-caption text-on-surface-variant">
                  A saved payment ends read-only at once.
                </p>
              )}
            </div>
          )}
          <Panel title="Payments">
            {account.payments.length === 0 ? (
              <p>None recorded.</p>
            ) : (
              <Rows>
                {account.payments.map((p) => (
                  <Row
                    key={p.id}
                    title={`${rupees(p.amountPaise)} · ${p.reference}`}
                    text={[
                      `Paid ${day(p.paidOn)}`,
                      paidFor(p.setupPaise, p.from, p.to) &&
                        `for ${paidFor(p.setupPaise, p.from, p.to)}`,
                      p.note,
                      p.by === null && isOnline(p) ? 'Paid online' : `By ${p.by ?? 'someone'}`,
                      refundText(orders.find((o) => o.id === p.id)),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    end={
                      <span className="flex items-center gap-3">
                        {p.replaced ? (
                          <Chip status="free" label="Replaced" />
                        ) : p.amountPaise === 0 ? (
                          <Chip status="free" label="Cancelled" />
                        ) : (
                          <Chip status="paid" label="Paid" />
                        )}
                        {mayRecord && refundable(p.id) && (
                          <Button
                            look="secondary"
                            aria-label={`Refund ${p.reference}`}
                            onClick={() => setRefund(refundable(p.id))}
                          >
                            Refund
                          </Button>
                        )}
                        {mayRecord && !p.replaced && !isOnline(p) && (
                          <Button
                            look="secondary"
                            aria-label={`Correct ${p.reference}`}
                            onClick={() => setOpen({ correct: p })}
                          >
                            Correct
                          </Button>
                        )}
                      </span>
                    }
                  />
                ))}
              </Rows>
            )}
          </Panel>
          <OnlineRows orders={orders} mayRefund={mayRecord} onRefund={setRefund} />
          {refund && (
            <Refund
              id={id}
              order={refund}
              setupStarted={account.setup.startedAt}
              onClose={() => setRefund(undefined)}
              onSaved={() => {
                setRefund(undefined);
                page.reload();
                online.reload();
              }}
            />
          )}
          {starting && (
            <StartSetup
              id={id}
              onClose={() => setStarting(false)}
              onSaved={() => {
                setStarting(false);
                page.reload();
              }}
            />
          )}
          {extending && account.countdown && (
            <MoreDays
              id={id}
              given={account.countdown.extraUntil}
              onClose={() => setExtending(false)}
              onSaved={() => {
                setExtending(false);
                page.reload();
              }}
            />
          )}
          {open && (
            <Entry
              id={id}
              account={account}
              correct={open.correct}
              onClose={() => setOpen(undefined)}
              onSaved={() => {
                setOpen(undefined);
                page.reload();
              }}
            />
          )}
        </div>
      )}
    </Ready>
  );
}

/** It came through the payment service, so only a refund takes it back. */
const isOnline = (p: Payment) => p.reference.startsWith('pay_');

function setupFacts({ setup, payments }: Account): [string, string][] {
  const { paise, paidPaise, offeredPaise, startedAt } = setup;
  const last = payments.find((p) => !p.replaced && p.setupPaise > 0);
  const state =
    paidPaise === 0
      ? 'not paid yet'
      : paidPaise >= paise
        ? `paid${last ? ` ${day(last.paidOn)}` : ''}`
        : `${rupees(paidPaise)} of it paid`;
  return [
    ...(paise > 0 ? [['Setup', `${rupees(paise)}, ${state}`] as [string, string]] : []),
    ...(startedAt !== null ? [['Setup started', day(startedAt)] as [string, string]] : []),
    ...(offeredPaise !== null
      ? [['Setup, not agreed yet', rupees(offeredPaise)] as [string, string]]
      : []),
  ];
}

const dueFor = ({ setupPaise, months }: NonNullable<Account['due']>) =>
  [setupPaise > 0 && 'setup', months > 0 && count(months, 'month')].filter(Boolean).join(' and ');

const setupWaits = ({ setup }: Account) =>
  setup.paise > 0 && setup.paidPaise >= setup.paise && setup.startedAt === null;

function StartSetup(props: { id: string; onClose: () => void; onSaved: () => void }) {
  const { id, onClose, onSaved } = props;
  const { busy, run } = useChange();
  const toast = useToast();
  const save = () =>
    run(`restaurants/${id}/setup-start`, {}).then(
      () => {
        toast('Setup started');
        onSaved();
      },
      (error: unknown) => toast(wordsFor(error), { failed: true }),
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title="Start the setup?"
      actions={
        <>
          <Button look="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy} onClick={() => void save()}>
            Start setup
          </Button>
        </>
      }
    >
      <p>
        The owner gets an email. From then on the setup cost is refunded only if we cannot finish
        it.
      </p>
    </Dialog>
  );
}

function MoreDays(props: {
  id: string;
  /** Days given before. They are never taken back. */
  given: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { id, given, onClose, onSaved } = props;
  const first = given !== null && given > today() ? given : today();
  const last = daysAfter(today(), 90);
  const [until, setUntil] = useState(daysAfter(today(), 7) > first ? daysAfter(today(), 7) : first);
  const [why, setWhy] = useState('');
  const { busy, run } = useChange();
  const toast = useToast();
  const ready = until >= first && until <= last && why.trim().length >= 5;
  const save = () =>
    run(`restaurants/${id}/more-days`, { until, reason: why.trim() }).then(
      () => {
        toast('Saved');
        onSaved();
      },
      (error: unknown) => toast(wordsFor(error), { failed: true }),
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title="Give more days"
      actions={
        <>
          <Button look="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy} disabled={!ready} onClick={() => void save()}>
            Give more days
          </Button>
        </>
      }
    >
      <p>
        Nothing becomes read-only before this day ends. The restaurant sees it in its activity log.
      </p>
      <Field
        label="Until"
        type="date"
        min={first}
        max={last}
        hint="At most 90 days from today"
        value={until}
        onChange={(e) => setUntil(e.target.value)}
      />
      <TextArea
        label="Why"
        hint="At least 5 letters"
        maxLength={500}
        value={why}
        onChange={(e) => setWhy(e.target.value)}
      />
    </Dialog>
  );
}

function Entry(props: {
  id: string;
  account: Account;
  correct: Payment | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { id, account, correct, onClose, onSaved } = props;
  const next = account.due?.from ?? (account.paidUntil ? dayAfter(account.paidUntil) : today());
  const setupDue = account.due?.setupPaise ?? 0;
  const expected = setupDue + (setupDue > 0 && account.due?.months === 0 ? 0 : account.monthPaise);
  const [amount, setAmount] = useState(
    correct ? plainRupees(correct.amountPaise) : expected > 0 ? plainRupees(expected) : '',
  );
  /** The most that can still be for the setup cost. */
  const setupMost = setupDue + (correct?.setupPaise ?? 0);
  const [setup, setSetup] = useState(plainRupees(correct ? correct.setupPaise : setupDue));
  const [paidOn, setPaidOn] = useState(correct?.paidOn ?? today());
  const [reference, setReference] = useState(correct?.reference ?? '');
  const [from, setFrom] = useState(correct?.from ?? next);
  const [to, setTo] = useState(correct?.to ?? monthEnd(next));
  const [note, setNote] = useState('');
  const { busy, run } = useChange();
  const toast = useToast();

  // The server's limits: no earlier, and no further ahead.
  const first = '2025-01-01';
  const last = (() => {
    const [y, m, d] = today().split('-').map(Number) as [number, number, number];
    const maxDay = new Date(Date.UTC(y, m - 1 + 60 + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + 60, Math.min(d, maxDay))).toISOString().slice(0, 10);
  })();
  const inside = (date: string) => date >= first && date <= last;
  const tooLong =
    from !== '' && to !== '' && to >= from && Date.parse(to) - Date.parse(from) > 800 * 86_400_000;
  const paise = readAmount(amount);
  // Cancelling takes the whole entry back.
  const setupPaise = paise === 0 || setupMost === 0 ? 0 : readAmount(setup);
  const setupTooMuch =
    setupPaise !== null && (setupPaise > setupMost || (paise !== null && setupPaise > paise));
  /** Then it pays for no days. */
  const onlySetup =
    paise === 0
      ? correct?.from === null
      : setupPaise !== null && setupPaise > 0 && setupPaise === paise;
  const clean = reference.replace(/\s/g, '').toUpperCase();
  const ready =
    paise !== null &&
    (correct !== undefined || paise > 0) &&
    /^[A-Z0-9-]{4,40}$/.test(clean) &&
    inside(paidOn) &&
    paidOn <= today() &&
    setupPaise !== null &&
    !setupTooMuch &&
    (onlySetup || (inside(from) && inside(to) && to >= from && !tooLong)) &&
    (correct === undefined || note.trim().length >= 5);
  const save = () =>
    run(`restaurants/${id}/payments`, {
      amountPaise: paise,
      paidOn,
      reference: clean,
      setupPaise,
      from: onlySetup ? null : from,
      to: onlySetup ? null : to,
      ...(correct ? { corrects: correct.id, note: note.trim() } : {}),
    }).then(
      () => {
        toast('Saved');
        onSaved();
      },
      (error: unknown) => toast(wordsFor(error), { failed: true }),
    );
  const title = correct ? 'Correct payment' : 'Record payment';
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      actions={
        <>
          <Button look="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy} disabled={!ready} onClick={() => void save()}>
            Save payment
          </Button>
        </>
      }
    >
      <p>
        {correct
          ? 'The old entry stays in the list. This one counts instead. Enter 0 to cancel it.'
          : 'A UPI payment you have received. A saved entry cannot be changed, only corrected.'}
      </p>
      <Field
        label="Amount"
        prefix="₹"
        inputMode="decimal"
        data-autofocus
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
      {setupMost > 0 && paise !== 0 && (
        <Field
          label="Of this, for the setup"
          prefix="₹"
          inputMode="decimal"
          hint={`At most ${rupees(setupMost)}`}
          error={setupTooMuch ? 'More than is due or paid' : undefined}
          value={setup}
          onChange={(e) => setSetup(e.target.value)}
        />
      )}
      <Field
        label="Paid on"
        type="date"
        min={first}
        max={today()}
        value={paidOn}
        onChange={(e) => setPaidOn(e.target.value)}
      />
      <Field
        label="UPI reference"
        hint="The UTR number in the bank or UPI app"
        maxLength={60}
        value={reference}
        onChange={(e) => setReference(e.target.value)}
      />
      {!onlySetup && (
        <>
          <Field
            label="Pays for, from"
            type="date"
            min={first}
            max={last}
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <Field
            label="To"
            type="date"
            min={from}
            max={last}
            hint={
              tooLong
                ? 'At most 800 days in one payment'
                : `Dates from ${first} to ${last}, at most 800 days`
            }
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </>
      )}
      {correct && (
        <TextArea
          label="Why"
          hint="At least 5 letters"
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      )}
    </Dialog>
  );
}
