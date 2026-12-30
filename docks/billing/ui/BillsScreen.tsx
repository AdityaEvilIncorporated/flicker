import { callServer, DockSlot, useSignedIn, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Chip, Empty } from '@flicker/ui';
import { useState } from 'react';
import { BillPage } from './BillPage';
import { BillChip, CARD, OfflineNote, ROW, useWork, Waiting } from './common';
import { useBills } from './data';
import { CorrectBill, MakeBill, TypedBill } from './Make';
import {
  billHref,
  BILLING_PATH,
  BILLS_HREF,
  clockText,
  rupees,
  shortNumber,
  today,
  type Bill,
} from './model';
import { RefundPage, VoidPage } from './GiveBack';
import { SplitPage } from './SplitPage';
import type { ShownBill } from './shown';

function readLabel(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return '';
  }
}

/** The list, one bill, or one step on it: what follows `bills/` says which. */
export default function BillsScreen({ canChange, rest }: ScreenProps) {
  const [first = '', second = '', third = ''] = rest.split('/');
  const page = () => {
    if (first === '') return <List canChange={canChange} />;
    if (canChange && first === 'make') {
      return <MakeBill key={rest} orderIds={second} label={readLabel(third)} />;
    }
    if (canChange && first === 'new') return <TypedBill />;
    if (canChange && second === 'split') return <SplitPage key={first} billId={first} />;
    if (canChange && second === 'correct') return <CorrectBill key={first} billId={first} />;
    if (canChange && second === 'void') return <VoidPage key={first} billId={first} />;
    if (canChange && second === 'refund') return <RefundPage key={first} billId={first} />;
    return <BillPage key={first} billId={first} canChange={canChange} />;
  };
  // On a wide screen the list stays beside the bill. A step on it gets the whole page.
  const isBill = first !== '' && second === '' && first !== 'new';
  if (first === '' || isBill) {
    return (
      <div className="lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-6">
        <div className={`mx-auto w-full max-w-md ${isBill ? 'hidden lg:block' : ''}`}>
          <List canChange={canChange} current={first} />
        </div>
        <div className="mx-auto w-full max-w-md lg:max-w-none">{isBill && page()}</div>
      </div>
    );
  }
  return <div className="mx-auto flex w-full max-w-md flex-col gap-3">{page()}</div>;
}

function List({ canChange, current = '' }: { canChange: boolean; current?: string }) {
  const { can, isOn } = useSignedIn();
  const [day, setDay] = useState(today);
  const mayMake = canChange && can('bills.issue');
  return (
    <div className="flex flex-col gap-3">
      {mayMake && isOn('orders') && (
        <section aria-labelledby="to-bill" className="flex flex-col gap-2">
          <h2 id="to-bill" className="text-title">
            To bill
          </h2>
          <DockSlot name="billing.to-bill" />
        </section>
      )}
      <section aria-labelledby="made" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <h2 id="made" className="text-title">
            {day === today() ? 'Today' : 'Bills'}
          </h2>
          <input
            type="date"
            aria-label="Day"
            value={day}
            max={today()}
            onChange={(e) => e.target.value !== '' && setDay(e.target.value)}
            className="h-touch rounded-md border border-outline bg-surface-bright px-3 text-body-lg"
          />
        </div>
        <Made key={day} day={day} current={current} />
      </section>
      {mayMake && (
        <Button look="secondary" onClick={() => (window.location.hash = `${BILLS_HREF}/new`)}>
          Bill without an order
        </Button>
      )}
    </div>
  );
}

function Made({ day, current }: { day: string; current: string }) {
  const { bills, next: firstNext, error, loadedAt, reload } = useBills(day);
  const { run, busy } = useWork();
  const [older, setOlder] = useState<{ bills: Bill[]; next: string | null }>();
  const next = older ? older.next : firstNext;
  const more = () =>
    run(async () => {
      if (next === null) return;
      const page = await callServer<{ bills: Bill[]; next: string | null }>(
        `${BILLING_PATH}/bills?day=${day}&after=${next}&limit=100`,
      );
      setOlder((now) => ({ bills: [...(now?.bills ?? []), ...page.bills], next: page.next }));
    });
  const listed = new Set(bills?.map((b) => b.billId));
  const all = [
    ...(bills ?? []),
    ...(older?.bills ?? [])
      .filter((b) => !listed.has(b.billId))
      .map((b): ShownBill => ({ ...b, unsent: false, notes: [] })),
  ];
  return (
    <>
      <OfflineNote since={loadedAt}>
        No internet. Bills that other devices made since are not here.
      </OfflineNote>
      {!bills ? (
        <Waiting error={error} reload={reload} what="the bills" />
      ) : all.length === 0 ? (
        <Empty title="No bills on this day" />
      ) : (
        <ul aria-label="Bills" className={CARD}>
          {all.map((b) => (
            <li key={b.billId}>
              <a
                href={billHref(b.billId)}
                aria-current={b.billId === current ? 'true' : undefined}
                className={`${ROW} aria-[current]:bg-primary-container aria-[current]:text-on-primary-container`}
              >
                <span className="min-w-0 grow">
                  <span className="block truncate text-label-lg">
                    {b.label ?? 'Without an order'}
                  </span>
                  <span className="block text-caption">
                    {shortNumber(b.number)} · {clockText(b.issuedAt)}
                  </span>
                </span>
                <span className={`text-label-lg ${b.void ? 'font-normal line-through' : ''}`}>
                  {rupees(b.void ? b.totalPaise : b.payablePaise)}
                </span>
                <BillChip bill={b} />
                {b.refundedPaise > 0 && (
                  <Chip status="paid" label={`${rupees(b.refundedPaise)} refunded`} />
                )}
              </a>
            </li>
          ))}
        </ul>
      )}
      {next !== null && (
        <Button look="secondary" busy={busy} onClick={() => void more()}>
          Show older bills
        </Button>
      )}
    </>
  );
}
