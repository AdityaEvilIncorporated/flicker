import { DockSlot, useDevice, useOnline, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, useToast } from '@flicker/ui';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  BillChip,
  CARD,
  hasChip,
  Header,
  Hint,
  Pair,
  ROW,
  useChange,
  useWork,
  Waiting,
} from './common';
import { useBill } from './data';
import {
  billHref,
  BILLING_PATH,
  BILLS_HREF,
  clockText,
  dayText,
  exact,
  isMonthOver,
  rupees,
  shortNumber,
} from './model';
import { cameFrom } from './handover';
import { PrintButton } from './NotePage';
import { Paper } from './Paper';
import { canTakeChargeOff, KIND, type ShownBill } from './shown';

export function BillPage({ billId, canFinish }: { billId: string; canFinish: boolean }) {
  const { bill, error, reload } = useBill(billId);
  const { can } = useSignedIn();
  const back = can('bills.issue') ? BILLS_HREF : cameFrom();
  if (!bill) {
    return (
      <div className="flex flex-col gap-3">
        <Header back={back} title="Bill" />
        <Waiting error={error} reload={reload} what="the bill" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Header
        back={back}
        title={bill.label ?? `Bill ${shortNumber(bill.number)}`}
        action={hasChip(bill) && <BillChip bill={bill} />}
      />
      {bill.notes.length > 0 && (
        <div className="rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container">
          {bill.where === 'held' && <p>A manager has to decide before this bill counts.</p>}
          {bill.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
          <a
            href={bill.where === 'refused' ? '#/records' : '#/records/review'}
            className="flex min-h-touch items-center underline"
          >
            {bill.where === 'refused' ? 'See what is on this device' : 'See what to check'}
          </a>
        </div>
      )}
      <Since bill={bill} />
      <Paper bill={bill} />
      <div className="flex flex-col gap-3 print:hidden">
        <ToPay bill={bill} />
        {bill.refunds.length > 0 && (
          <section aria-label="Refunds" className={`${CARD} *:p-3`}>
            {bill.refunds.map((r) => (
              <Pair
                key={r.id}
                name={`Refunded ${dayText(r.at)}, ${clockText(r.at)}: ${r.reason}`}
                value={exact(-r.amountPaise)}
              />
            ))}
            <Pair strong name="Left" value={rupees(bill.payablePaise - bill.refundedPaise)} />
          </section>
        )}
        {bill.creditNotes && bill.creditNotes.length > 0 && (
          <section aria-label="Credit notes" className={CARD}>
            {bill.creditNotes.map((n) => (
              <a key={n.id} href={`${billHref(billId)}/note/${n.id}`} className={ROW}>
                <span className="min-w-0 grow">
                  <span className="block break-words">Credit note {n.number}</span>
                  <span className="block text-caption text-on-surface-variant">
                    {dayText(n.issuedAt)}
                  </span>
                </span>
                <span className="shrink-0">{exact(-n.totalPaise)}</span>
                <ChevronRight aria-hidden className="size-5 shrink-0" />
              </a>
            ))}
          </section>
        )}
        {bill.split && (
          <section
            aria-label={`Split between ${bill.split.parts.length}`}
            className={`${CARD} *:p-3`}
          >
            {bill.split.parts.map((p, i) => (
              <Pair
                key={i}
                name={`Person ${i + 1}`}
                value={<strong>{rupees(p.amountPaise)}</strong>}
              />
            ))}
          </section>
        )}
        {bill.void === null && bill.where === undefined && (
          <DockSlot name="billing.bill" context={{ billId }} />
        )}
        {canFinish && <Actions bill={bill} reload={reload} />}
      </div>
    </div>
  );
}

/**
 * Where Payments, if it is on, takes the money. Not in `billing.bill`, which is only for bills that
 * the server has: guests also pay without internet, and get money back on a bill that is void.
 */
function ToPay({ bill }: { bill: ShownBill }) {
  const { billId, where, business, split } = bill;
  // What was paid on a corrected bill counts on the new one.
  const moved = bill.void !== null && bill.void.otherBillId !== null;
  if (moved || where === 'held' || where === 'refused') return null;
  const shares = split && bill.refundedPaise === 0 ? split.parts.map((p) => p.amountPaise) : [];
  return (
    <DockSlot
      name="billing.pay"
      context={{
        billId,
        number: shortNumber(bill.number),
        payee: business.name,
        owedPaise: String(bill.void === null ? bill.payablePaise - bill.refundedPaise : 0),
        shares: JSON.stringify(shares),
        isVoid: bill.void === null ? 'no' : 'yes',
        unsent: bill.unsent ? 'yes' : 'no',
      }}
    />
  );
}

/** What became of a bill that does not count, and which one does. */
function Since({ bill }: { bill: ShownBill }) {
  const { void: gone, numbers, people } = bill;
  if (!gone) return null;
  const other = gone.otherBillId;
  const number = other === null ? undefined : numbers[other];
  const by = gone.staffId === null ? 'the owner' : people[gone.staffId];
  const yes = gone.approvedBy === null ? undefined : people[gone.approvedBy];
  return (
    <div className="rounded-md border border-error bg-error-container p-3 text-on-error-container">
      <p className="text-label-lg">
        {gone.kind === 'duplicate'
          ? 'Billed twice without internet. This one does not count.'
          : gone.reason}
      </p>
      {gone.kind !== 'duplicate' && (
        <p>
          {gone.kind === 'correction' ? 'Replaced' : 'Voided'} {dayText(gone.at)},{' '}
          {clockText(gone.at)}
          {by && ` by ${by}`}
          {yes && `, approved by ${yes}`}
        </p>
      )}
      {other !== null && number !== undefined && (
        <a href={billHref(other)} className="flex min-h-touch items-center underline">
          {gone.kind === 'correction' ? 'See the new bill' : 'See the bill that counts'}{' '}
          {shortNumber(number)}
        </a>
      )}
    </div>
  );
}

function Actions({ bill, reload }: { bill: ShownBill; reload: () => void }) {
  const { can } = useSignedIn();
  const online = useOnline();
  const device = useDevice();
  const toast = useToast();
  const change = useChange();
  const { run, busy } = useWork();
  if (bill.void !== null || bill.where === 'held' || bill.where === 'refused') return null;

  const { billId, unsent, refundedPaise } = bill;
  const takeOff = () =>
    run(async () => {
      const done = await change(
        { path: `${BILLING_PATH}/bills/${billId}/service-charge/off`, body: {}, unsent },
        { kind: KIND.chargeOff, body: { billId } },
      );
      toast('Service charge taken off');
      if (done === 'sent') reload();
    });
  const go = (to: string) => () => (window.location.hash = `${billHref(billId)}/${to}`);
  const mayIssue = can('bills.issue');
  // The server has to have the bill, and the answer comes at once.
  const connected = online && !unsent;
  const hasNote = (bill.creditNotes ?? []).length > 0;
  const isFinal = refundedPaise > 0 || hasNote || isMonthOver(bill);
  const because =
    refundedPaise > 0 ? 'has a refund' : hasNote ? 'has a credit note' : 'is from an earlier month';
  const why: ReactNode = isFinal ? (
    <>
      This bill {because}, so it cannot be corrected or voided. Refund what is wrong on it, and make
      a new bill for what is missing.
    </>
  ) : !connected ? (
    online ? (
      'Correct, refund and void wait until this bill is sent.'
    ) : (
      'Correct, refund and void need the internet.'
    )
  ) : undefined;
  return (
    <>
      {canTakeChargeOff(bill) && (
        <Button look="secondary" busy={busy} onClick={() => void takeOff()}>
          Take service charge off
        </Button>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button look="secondary" onClick={go('split')}>
          Split
        </Button>
        {mayIssue && (
          <>
            {device && !isFinal && (
              <Button look="secondary" disabled={!connected} onClick={go('correct')}>
                Correct
              </Button>
            )}
            <Button
              look="secondary"
              disabled={!connected || bill.payablePaise <= refundedPaise}
              onClick={go('refund')}
            >
              Refund
            </Button>
            {!isFinal && (
              <Button look="secondary" disabled={!connected} onClick={go('void')}>
                Void
              </Button>
            )}
          </>
        )}
      </div>
      <PrintButton />
      {mayIssue && why && <Hint>{why}</Hint>}
    </>
  );
}
