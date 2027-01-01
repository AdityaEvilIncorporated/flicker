import { useDevice, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Field } from '@flicker/ui';
import { useState } from 'react';
import { isAboveLimit } from '../calc';
import type { Discount as Given, TaxRules } from '../offline-bodies';
import { CARD, Header, Hint, Pair, Pick, problemText, useWork } from './common';
import { approve, approveHere, ManagerPin, PinRefused, type Manager } from './ManagerPin';
import { exact, readRupees, rupees } from './model';
import type { ShownBill } from './shown';
import { useWhy } from './WhyField';

type DeviceApproval = Awaited<ReturnType<NonNullable<ReturnType<typeof useDevice>>['approve']>>;

/** A discount with the manager's yes for exactly this amount, if it needs one. */
export interface Allowed {
  readonly discount: Given;
  readonly paise: number;
  readonly approvalId?: string;
  readonly here?: DeviceApproval;
  /** An offer that staff chose in Rewards. It needs no manager, and only the server can confirm it. */
  readonly offer?: { readonly pickId: string; readonly subtotalPaise: number };
}

const REASONS = ['Food was late', 'Regular guest', 'Dish was not good', 'Staff meal'];
const ACTION = 'discounts.give';

/** Whether this discount is above what the signed-in person may give alone. */
export function useNeedsManager(rules: TaxRules) {
  const { can } = useSignedIn();
  return (bill: Pick<ShownBill, 'subtotalPaise' | 'discount'>) =>
    !can(ACTION) &&
    isAboveLimit(rules, {
      subtotal: bill.subtotalPaise,
      discount: bill.discount?.amountPaise ?? 0,
    });
}

export function DiscountPage({
  billId,
  rules,
  tryIt,
  onDone,
  onBack,
}: {
  billId: string;
  rules: TaxRules;
  /** The bill with this discount. Undefined: it is more than the bill. */
  tryIt: (discount: Given) => ShownBill | undefined;
  onDone: (allowed: Allowed) => void;
  onBack: () => void;
}) {
  const device = useDevice();
  const needsManager = useNeedsManager(rules);
  const { run, busy } = useWork();
  const [type, setType] = useState<Given['type']>('percent');
  const [text, setText] = useState('');
  const [pinError, setPinError] = useState<string>();
  const { why, field } = useWhy('Reason', REASONS);

  const percent = /^\d{1,3}$/.test(text.trim()) ? Number(text) : 0;
  const value = type === 'percent' ? (percent <= 100 ? percent : 0) : (readRupees(text) ?? 0);
  // A preview needs a reason too, and the real one may still be empty.
  const bill = value > 0 ? tryIt({ type, value, reason: why || '-' }) : undefined;
  const paise = bill?.discount?.amountPaise ?? 0;
  const pin = bill !== undefined && needsManager(bill);

  const give = (manager?: Manager) =>
    run(
      async () => {
        setPinError(undefined);
        const allowed = { discount: { type, value, reason: why }, paise };
        if (!manager) return onDone(allowed);
        const about = { action: ACTION, recordId: billId, amountPaise: paise };
        const approvalId = device?.online() ? await approve(manager, about) : undefined;
        // Also for this device: the internet may go before the bill is made.
        const here = device
          ? await approveHere(device, manager, about).catch((error: unknown) => {
              if (approvalId === undefined) throw error;
              return undefined;
            })
          : undefined;
        onDone({
          ...allowed,
          ...(approvalId === undefined ? {} : { approvalId }),
          ...(here === undefined ? {} : { here }),
        });
      },
      (error) => setPinError(error instanceof PinRefused ? error.message : problemText(error)),
    );

  return (
    <>
      <Header back={onBack} title="Discount" />
      <Pick
        label="Kind of discount"
        value={type}
        options={[
          ['percent', 'Percent'],
          ['amount', 'Amount'],
        ]}
        onChange={(next) => {
          setType(next);
          setText('');
        }}
      />
      <Field
        label={type === 'percent' ? 'Percent' : 'Amount'}
        inputMode={type === 'percent' ? 'numeric' : 'decimal'}
        autoComplete="off"
        maxLength={12}
        prefix={type === 'percent' ? '%' : '₹'}
        value={text}
        error={text !== '' && !bill ? 'This is not a discount for this bill.' : undefined}
        onChange={(e) => setText(e.target.value)}
      />
      {field}
      {bill && (
        <div className={`${CARD} *:px-4 *:py-3`}>
          <Pair name="Discount" value={exact(-paise)} />
          <Pair name="New total" value={<strong>{rupees(bill.totalPaise)}</strong>} />
        </div>
      )}
      {pin ? (
        <>
          <Hint>Above {rules.discountLimitPercent}% needs a manager.</Hint>
          <ManagerPin
            key={paise}
            action={ACTION}
            error={pinError}
            disabled={busy || why === ''}
            onPin={(manager) => void give(manager)}
          />
        </>
      ) : (
        <Button busy={busy} disabled={!bill || why === ''} onClick={() => void give()}>
          Add discount
        </Button>
      )}
    </>
  );
}
