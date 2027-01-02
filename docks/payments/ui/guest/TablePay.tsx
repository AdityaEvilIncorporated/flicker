import { callServer, useServer, type PartProps } from '@flicker/dock-sdk/ui';
import { formatPaise } from '@flicker/money';
import { Button, Field, QrDisplay } from '@flicker/ui';
import { CircleCheck, Hourglass, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ANSWER_MS, Hint, Pick, Problem, refusalOf, useOneAtATime } from '../common';
import { readRupees, rupees, upiLink } from '../model';
import {
  guestProblem,
  shortWords,
  type GuestClaim,
  type GuestTable,
  type TableBill,
} from './model';

/** While somebody else is in their UPI app, nobody tells this page when they gave up. */
const LOOK_AGAIN_MS = 60_000;

/**
 * On the page of a guest's table: their bill, and paying it in their own UPI app. The money goes
 * straight to the restaurant and nothing here can see it, so only staff can say that it came.
 * With `view: short` it is one line that leads here.
 */
export default function TablePay({ context, onPick }: PartProps) {
  const path = `/api/visits/${encodeURIComponent(context['visitId'] ?? '')}/docks/payments`;
  const { data, loadedAt, reload } = useServer<GuestTable>(`${path}/table`, { live: true });
  const othersPaying = data?.bills.some((b) =>
    b.claims.some((c) => !c.mine && c.state === 'paying'),
  );
  useEffect(() => {
    if (!othersPaying) return undefined;
    const timer = setTimeout(() => reload({ background: true }), LOOK_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [othersPaying, loadedAt, reload]);

  if (!data) return null;
  if (context['view'] === 'short') {
    const words = shortWords(data);
    return words === undefined ? null : (
      <button
        type="button"
        onClick={() => onPick?.('bill')}
        className="flex min-h-touch items-center justify-between gap-3 rounded bg-bill-due px-4 py-2 text-left text-on-bill-due"
      >
        <span aria-live="polite">{words}</span>
        <span className="text-label-lg">See</span>
      </button>
    );
  }
  return data.bills.map((bill) => (
    <Bill
      key={bill.billId}
      bill={bill}
      upiId={data.upiId}
      path={path}
      reload={() => reload({ background: true })}
    />
  ));
}

const Row = ({
  name,
  value,
  strong = false,
}: {
  name: ReactNode;
  value: string;
  strong?: boolean;
}) => (
  <p
    className={`flex justify-between gap-3 ${strong ? 'text-heading' : 'text-on-surface-variant'}`}
  >
    <span className="min-w-0 break-words">{name}</span>
    <span className="shrink-0">{value}</span>
  </p>
);

const amountText = (amount: TableBill['lines'][number]['amount']) =>
  amount.unit === 'piece'
    ? `${amount.count} ×`
    : amount.grams >= 1000
      ? `${amount.grams / 1000} kg`
      : `${amount.grams} g`;

function Bill({
  bill,
  upiId,
  path,
  reload,
}: {
  bill: TableBill;
  upiId: string | null;
  path: string;
  reload: () => void;
}) {
  const { claims, duePaise, paidPaise } = bill;
  const mine = claims.findLast((c) => c.mine);
  const paying = claims.find((c) => c.mine && c.state === 'paying');
  // An older one is of no use once they tried again or the bill is paid.
  const missing = mine?.state === 'missing' && duePaise > 0 ? mine : undefined;
  return (
    <section aria-label="Your bill" className="flex flex-col gap-4">
      <div className="paper divide-y divide-outline-variant pb-3">
        <div className="flex flex-col gap-1 px-4 py-3">
          <p className="flex items-baseline justify-between gap-3">
            <span className="text-heading">Your bill</span>
            <span className="text-caption text-on-surface-variant">{bill.number}</span>
          </p>
        </div>
        <ul aria-label="On the bill" className="flex flex-col gap-1 px-4 py-3">
          {bill.lines.map((line, i) => (
            <li key={i}>
              <p className="flex justify-between gap-3">
                <span className="min-w-0 break-words">
                  {amountText(line.amount)} {line.name}
                  {line.variantName && ` (${line.variantName})`}
                </span>
                <span className="shrink-0">{rupees(line.linePaise)}</span>
              </p>
              {line.choices.length > 0 && (
                <p className="text-caption text-on-surface-variant">
                  {line.choices
                    .map((c) => (c.count > 1 ? `${c.count} × ${c.name}` : c.name))
                    .join(', ')}
                </p>
              )}
            </li>
          ))}
        </ul>
        <Sums bill={bill} />
        {(paidPaise > 0 || duePaise === 0) && (
          <div className="flex flex-col gap-1 px-4 py-3">
            {paidPaise > 0 && duePaise > 0 && <Row name="Paid" value={rupees(paidPaise)} />}
            {duePaise > 0 && <Row strong name="Still to pay" value={rupees(duePaise)} />}
            {duePaise === 0 && <Note icon={CircleCheck}>Nothing to pay now. Thank you!</Note>}
          </div>
        )}
      </div>

      {claims.map((claim) => (
        <Claim key={claim.id} claim={claim} isPaid={duePaise === 0} />
      ))}
      {missing && (
        <Note icon={TriangleAlert} role="alert">
          The restaurant has not got {rupees(missing.amountPaise)} yet. Show your waiter the payment
          in your UPI app before you pay again.
        </Note>
      )}
      {paying && upiId !== null && (
        <Paying bill={bill} claim={paying} upiId={upiId} path={path} reload={reload} />
      )}
      {!paying && bill.openPaise > 0 && upiId !== null && (
        <Choose
          // A new amount is a new choice.
          key={`${duePaise} ${bill.openPaise}`}
          bill={bill}
          upiId={upiId}
          path={path}
          reload={reload}
        />
      )}
      {duePaise > 0 && upiId === null && <Hint>Pay your waiter or at the counter.</Hint>}
    </section>
  );
}

/** From the dishes to the total. The rows add up: tax that the prices have in them comes last. */
function Sums({ bill }: { bill: TableBill }) {
  const added = bill.taxes.filter((tax) => !tax.included);
  const rows: (readonly [string, number])[] = [
    ['Discount', -bill.discountPaise],
    ['Service charge (added with your OK)', bill.serviceChargePaise],
    ...added.map((tax) => [tax.name, tax.paise] as const),
    ['Round off', bill.roundOffPaise],
    ['Service charge taken off', -bill.chargeOffPaise],
  ];
  const shown = rows.filter(([, paise]) => paise !== 0);
  const text = (paise: number) => (paise < 0 ? `−${formatPaise(-paise)}` : formatPaise(paise));
  return (
    <div className="flex flex-col gap-1 px-4 py-3">
      {shown.length > 0 && <Row name="Subtotal" value={text(bill.subtotalPaise)} />}
      {shown.map(([name, paise]) => (
        <Row key={name} name={name} value={text(paise)} />
      ))}
      <Row strong name="Total" value={rupees(bill.payablePaise)} />
      {bill.taxes
        .filter((tax) => tax.included)
        .map((tax) => (
          <Row key={tax.name} name={`Prices include ${tax.name}`} value={text(tax.paise)} />
        ))}
      {bill.refundedPaise > 0 && <Row name="Given back" value={text(-bill.refundedPaise)} />}
    </div>
  );
}

const Note = ({
  icon: Icon,
  role = 'status',
  children,
}: {
  icon: LucideIcon;
  role?: 'status' | 'alert';
  children: ReactNode;
}) => (
  <p role={role} className="flex gap-2">
    <Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
    <span>{children}</span>
  </p>
);

function Claim({ claim, isPaid }: { claim: GuestClaim; isPaid: boolean }) {
  const sum = rupees(claim.amountPaise);
  if (claim.state === 'received') {
    return isPaid ? null : <Note icon={CircleCheck}>The restaurant has received {sum}.</Note>;
  }
  if (claim.state === 'paying' && !claim.mine) {
    return <Note icon={Hourglass}>Someone at your table is paying {sum} now.</Note>;
  }
  return null;
}

/** How much, and then the UPI app opens. */
function Choose({
  bill,
  upiId,
  path,
  reload,
}: {
  bill: TableBill;
  upiId: string;
  path: string;
  reload: () => void;
}) {
  const { openPaise, duePaise } = bill;
  const shares = bill.shares.filter((s) => s.paise <= openPaise);
  const [part, setPart] = useState('all');
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useOneAtATime();
  /** The same try keeps its id when it is sent again. */
  const tried = useRef<{ key: string; id: string }>(undefined);
  const share = shares.find((s) => String(s.index) === part);
  const amount = share?.paise ?? (part === 'all' ? openPaise : readRupees(typed));
  const ok = amount !== undefined && amount > 0 && amount <= openPaise;

  const start = () =>
    run(
      async () => {
        if (!ok) return;
        setProblem(undefined);
        const body = {
          ...{ billId: bill.billId, amountPaise: amount, duePaise },
          shareIndex: share?.index ?? null,
        };
        const key = JSON.stringify(body);
        const id = tried.current?.key === key ? tried.current.id : crypto.randomUUID();
        tried.current = { key, id };
        await callServer(`${path}/claims`, {
          ...{ method: 'POST', recordId: id, timeoutMs: ANSWER_MS, quiet: true, body },
        });
        reload();
        window.location.assign(upiLink({ upiId, name: bill.seller }, amount, bill.number));
      },
      (error) => {
        setProblem(guestProblem(error));
        if (refusalOf(error) !== undefined) reload();
      },
    );

  return (
    <div className="flex flex-col gap-3">
      <Pick
        label="How much"
        value={part}
        options={[
          ['all', `${openPaise === duePaise ? 'All' : 'The rest'}, ${rupees(openPaise)}`],
          ...shares.map((s): [string, string] => [
            String(s.index),
            `Person ${s.index + 1}, ${rupees(s.paise)}`,
          ]),
          ['part', 'Another amount'],
        ]}
        onChange={setPart}
      />
      {part === 'part' && (
        <Field
          label="Amount"
          prefix="₹"
          inputMode="decimal"
          autoComplete="off"
          maxLength={12}
          value={typed}
          error={
            typed !== '' && !ok
              ? amount !== undefined && amount > openPaise
                ? `Only ${rupees(openPaise)} is to pay.`
                : 'Check the amount'
              : undefined
          }
          onChange={(e) => setTyped(e.target.value)}
        />
      )}
      <Button block busy={busy} disabled={!ok} onClick={() => void start()}>
        {ok ? `Pay ${rupees(amount)} by UPI` : 'Enter the amount'}
      </Button>
      <Problem text={problem} />
    </div>
  );
}

/** They went to their UPI app. It tells this page nothing, so staff look whether the money came. */
function Paying({
  bill,
  claim,
  upiId,
  path,
  reload,
}: {
  bill: TableBill;
  claim: GuestClaim;
  upiId: string;
  path: string;
  reload: () => void;
}) {
  const sum = rupees(claim.amountPaise);
  /** Somebody else may have paid the bill meanwhile. Then nothing here leads to paying it twice. */
  const isOpen = claim.amountPaise <= bill.duePaise;
  const link = upiLink({ upiId, name: bill.seller }, claim.amountPaise, bill.number);
  const [code, setCode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useOneAtATime();
  const stop = () =>
    run(
      async () => {
        setProblem(undefined);
        await callServer(`${path}/claims/${claim.id}/stop`, {
          ...{ method: 'POST', timeoutMs: ANSWER_MS, quiet: true, body: {} },
        });
        reload();
      },
      (error) => setProblem(guestProblem(error)),
    );

  return (
    <section aria-label={`Paying ${sum}`} className="flex flex-col gap-4">
      {isOpen && (
        <>
          <p>
            Pay {sum} to {bill.seller} in your UPI app.
          </p>
          <a
            href={link}
            className="flex min-h-touch items-center justify-center rounded bg-surface-high px-5 py-2 text-label-lg"
          >
            Open UPI app
          </a>
          <div className="flex flex-col gap-2 border-t border-outline-variant pt-3">
            <p className="text-on-surface-variant">
              Does it not open, or say no? Pay {sum} to this UPI ID yourself:
            </p>
            <p className="flex items-center justify-between gap-3">
              <span className="min-w-0 text-title break-all select-all">{upiId}</span>
              <Button
                look="quiet"
                onClick={() =>
                  void navigator.clipboard?.writeText(upiId).then(
                    () => setCopied(true),
                    () => undefined,
                  )
                }
              >
                <span aria-live="polite">{copied ? 'Copied' : 'Copy ID'}</span>
              </Button>
            </p>
            {code ? (
              <QrDisplay value={link} label={`UPI code for ${sum}`} />
            ) : (
              <Button look="quiet" className="self-start px-0" onClick={() => setCode(true)}>
                Show a code to pay from another phone
              </Button>
            )}
          </div>
        </>
      )}
      <Note icon={Hourglass}>Your waiter checks that {sum} came.</Note>
      <Button block look="secondary" busy={busy} onClick={() => void stop()}>
        I did not pay
      </Button>
      <Problem text={problem} />
    </section>
  );
}
