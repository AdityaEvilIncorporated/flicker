import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import { Button, Empty, ErrorState, Field } from '@flicker/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { rupees } from '../rupees';
import { errorText } from '../base/errors';
import { Failure, LinkRow, LIST, Page, Waiting } from '../base/parts';
import { dayText } from '../setup/data';
import {
  approvalText,
  autopayWays,
  cardText,
  forText,
  PAY_HASH,
  reasonText,
  stateText,
  usePay,
  type Pay,
} from './data';
import { START_KEY, type Start } from './start';

const PLAN_HASH = '#/settings/plan';

/** `#/settings/plan/...`: how to pay, approving autopay, what became of a payment, and receipts. */
export function PayPages({ rest }: { rest: string }) {
  const [page, id = '', left] = rest.split('/');
  if (page === 'check') return <Check key={id} id={id} left={left === 'left'} />;
  if (page === 'receipt') return <Receipt id={id} />;
  return <Paying way={id === 'card' || id === 'upi' || id === 'autopay' ? id : undefined} />;
}

/** The data of the page, or what stands there instead. */
function Loaded({
  title,
  back,
  children,
}: {
  title: string;
  back: string;
  children: (pay: Pay, reload: ReturnType<typeof usePay>['reload']) => ReactNode;
}) {
  const { pay, none, error, reload } = usePay();
  return (
    <Page title={title} back={back}>
      {pay ? (
        children(pay, reload)
      ) : none ? (
        <Empty title="Online payment is not available">Ask us how to pay.</Empty>
      ) : (
        <Waiting error={error} retry={reload} />
      )}
    </Page>
  );
}

function Lines({ rows }: { rows: readonly (readonly [name: string, value: ReactNode])[] }) {
  return (
    <dl className={LIST}>
      {rows.map(([name, value]) => (
        <div key={name} className="flex min-h-14 items-center justify-between gap-3 px-4 py-2">
          <dt className="shrink-0">{name}</dt>
          <dd className="min-w-0 text-right text-title wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Paying({ way }: { way: 'card' | 'upi' | 'autopay' | undefined }) {
  return (
    <Loaded title={way === undefined ? 'Pay' : 'Autopay'} back={PLAN_HASH}>
      {(pay, reload) => {
        if (pay.charging) {
          return (
            <Empty title="A payment is being checked">
              Your autopay is being charged now. We will email you. Please do not pay again.
            </Empty>
          );
        }
        if (way === undefined && pay.ways.once && pay.now !== null) {
          return <PayOnce pay={pay} now={pay.now} reload={reload} />;
        }
        const possible = autopayWays(pay);
        const [only, other] = possible;
        const picked = possible.find((w) => w === way) ?? (other === undefined ? only : undefined);
        if (picked !== undefined) return <Approve pay={pay} way={picked} reload={reload} />;
        return only !== undefined ? <PickAutopay /> : <NothingToPay then={pay.then} />;
      }}
    </Loaded>
  );
}

function NothingToPay({ then }: Pick<Pay, 'then'>) {
  return (
    <Empty title="Nothing to pay now">
      {then ? `The next payment is ${thenText(then)}.` : 'We will tell you when there is.'}
    </Empty>
  );
}

const thenText = (then: Pay['then']) =>
  then === null ? undefined : `${rupees(then.paise)} on ${dayText(then.on)}`;

/** This payment alone. It needs no autopay, and the next one is paid the same way. */
function PayOnce({
  pay,
  now,
  reload,
}: {
  pay: Pay;
  now: NonNullable<Pay['now']>;
  reload: () => void;
}) {
  const { busy, error, begin } = useStart(reload);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void begin('once', { paise: now.paise });
      }}
    >
      <Today pay={pay} />
      <p className="text-on-surface-variant">
        {pay.autopay === null
          ? 'Only this payment is taken. We email you when the next one is due.'
          : 'Autopay will not take this payment a second time.'}
      </p>
      <Failure>{error}</Failure>
      <Button type="submit" block busy={busy}>
        Pay {rupees(now.paise)}
      </Button>
      {pay.autopay === null && autopayWays(pay).length > 0 && (
        <Button
          look="quiet"
          block
          onClick={() => void (window.location.hash = `${PAY_HASH}/autopay`)}
        >
          Turn on autopay instead
        </Button>
      )}
    </form>
  );
}

function PickAutopay() {
  return (
    <>
      <p>Taken by itself each month. We email you before.</p>
      <ul aria-label="Pay with" className={LIST}>
        <LinkRow href={`${PAY_HASH}/card`} title="Card" />
        <LinkRow href={`${PAY_HASH}/upi`} title="UPI" />
      </ul>
    </>
  );
}

function Today({ pay: { now, then } }: { pay: Pay }) {
  return (
    <Lines
      rows={[
        ['Today', now === null ? 'Nothing' : rupees(now.paise)],
        ...(now !== null && now.period !== null
          ? [['For', `${dayText(now.period.from)} to ${dayText(now.period.to)}`] as const]
          : []),
        ...(now !== null && now.setupPaise > 0
          ? [['Of this, setup once', rupees(now.setupPaise)] as const]
          : []),
        ...(then !== null ? [['Then', thenText(then)] as const] : []),
      ]}
    />
  );
}

function Approve({ pay, way, reload }: { pay: Pay; way: 'card' | 'upi'; reload: () => void }) {
  const { now, then, maxPaise, confirmPaise, askPhone } = pay;
  const [phone, setPhone] = useState('');
  const { busy, error, begin, clear } = useStart(reload);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void begin('autopay', {
          method: way,
          paise: now?.paise ?? confirmPaise,
          maxPaise,
          ...(askPhone ? { phone } : {}),
        });
      }}
    >
      <Lines
        rows={[
          ['Today', rupees(now?.paise ?? confirmPaise)],
          ...(then !== null ? [['Next payment', thenText(then)] as const] : []),
          ['Never more than', `${rupees(maxPaise ?? 0)} a month`],
        ]}
      />
      <p>
        {now === null &&
          `${rupees(confirmPaise)} only confirms your ${way === 'card' ? 'card' : 'account'}. It goes back to you by itself. `}
        A higher price needs your yes first. You can turn autopay off at any time.
      </p>
      {askPhone && (
        <Field
          label="Mobile number"
          hint="The bank asks for it with each payment"
          type="tel"
          autoComplete="tel"
          required
          value={phone}
          onChange={(e) => {
            setPhone(e.target.value);
            clear();
          }}
        />
      )}
      <Failure>{error}</Failure>
      <Button type="submit" block busy={busy}>
        {now === null ? 'Approve' : `Approve and pay ${rupees(now.paise)}`}
      </Button>
      <p className="text-caption text-on-surface-variant">
        {way === 'card'
          ? 'You type the card number on the payment service’s own form. We never see or keep it.'
          : 'You approve it in your UPI app.'}
      </p>
    </form>
  );
}

/** Makes the order and opens the payment page. Trying the same again after no answer makes no second. */
function useStart(reload: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [last, setLast] = useState<{ key: string; id: string }>();
  const begin = async (path: 'once' | 'autopay', body: object) => {
    const key = JSON.stringify([path, body]);
    const id = last?.key === key ? last.id : crypto.randomUUID();
    setLast({ key, id });
    setBusy(true);
    setError(undefined);
    try {
      const start = await callServer<Start>(`/api/pay/${path}`, {
        method: 'POST',
        body,
        recordId: id,
      });
      sessionStorage.setItem(START_KEY, JSON.stringify(start));
      window.location.assign('/pay');
      return;
    } catch (caught) {
      const code = caught instanceof ServerError ? caught.code : undefined;
      if (code === 'CHANGED_MEANWHILE') {
        setLast(undefined);
        reload();
      }
      setError(
        code === 'CHANGED_MEANWHILE'
          ? 'The amount has just changed. Look at it again.'
          : code === 'VALIDATION_FAILED'
            ? 'Check the mobile number.'
            : code === 'PAYMENT_PENDING'
              ? 'Your autopay is being charged now. Please do not pay again.'
              : code === 'PAYMENTS_UNAVAILABLE' || code === 'SERVICE_UNAVAILABLE'
                ? 'Online payment does not work right now. Nothing was charged. Try again later.'
                : errorText(caught),
      );
    }
    setBusy(false);
  };
  return { busy, error, begin, clear: () => setError(undefined) };
}

interface Outcome {
  readonly status: 'open' | 'waiting' | 'charging' | 'paid' | 'failed' | 'cancelled';
  readonly counted: boolean | null;
  readonly failure: string | null;
}
const ASK_MS = 3_000;
const ASK_LATER_MS = 15_000;

/** Back from the payment page. Only what our server says counts, so it is asked until it knows. */
function Check({ id, left }: { id: string; left: boolean }) {
  const [outcome, setOutcome] = useState<Outcome>();
  const [error, setError] = useState<ServerError>();
  const [round, setRound] = useState(0);
  const done = outcome?.status === 'paid' || outcome?.status === 'failed';
  const closed = left && outcome !== undefined && !done;
  useEffect(() => {
    if (done || closed) return undefined;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    const ask = () =>
      callServer<Outcome>(`/api/pay/orders/${id}/check`, { method: 'POST', background: true })
        .then(
          (found) => {
            if (gone) return true;
            setOutcome(found);
            setError(undefined);
            return found.status === 'paid' || found.status === 'failed' || left;
          },
          (caught: unknown) => {
            // No answer: it goes on asking. A refusal will not change.
            if (gone || !(caught instanceof ServerError)) return gone;
            const refused = caught.status >= 400 && caught.status < 500 && caught.status !== 429;
            if (refused) setError(caught);
            return refused;
          },
        )
        .then((stop) => {
          if (stop || gone) return;
          timer = setTimeout(
            () => void ask(),
            Date.now() - startedAt < 60_000 ? ASK_MS : ASK_LATER_MS,
          );
        });
    void ask();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [id, left, done, closed, round]);

  if (outcome?.status === 'paid') return <Paid id={id} counted={outcome.counted !== false} />;
  if (error) {
    return (
      <Page title="Payment" back={PLAN_HASH}>
        <ErrorState
          title="This payment is not here"
          action={<Button onClick={() => setRound((n) => n + 1)}>Try again</Button>}
        >
          {errorText(error)}
        </ErrorState>
      </Page>
    );
  }
  if (closed || outcome?.status === 'failed') {
    return (
      <Page title="Payment" back={PLAN_HASH}>
        <h2 className="text-headline">Not paid</h2>
        <p>
          {outcome.failure ? reasonText(outcome.failure) : 'The payment form was closed.'} If money
          left your account all the same, do not pay again. We will see it and email you.
        </p>
        <Button block onClick={() => void (window.location.hash = PAY_HASH)}>
          Try again
        </Button>
      </Page>
    );
  }
  return (
    <Page title="Payment" back={PLAN_HASH}>
      <div role="status" className="flex flex-col gap-2">
        <h2 className="text-headline">Checking your payment</h2>
        <p>This can take a minute. Please do not pay again.</p>
        <p>You can close this page, we will email you.</p>
      </div>
    </Page>
  );
}

function Paid({ id, counted }: { id: string; counted: boolean }) {
  return (
    <Loaded title="Payment" back={PLAN_HASH}>
      {(pay, reload) => <Settled id={id} counted={counted} pay={pay} reload={reload} />}
    </Loaded>
  );
}

function Settled({
  id,
  counted,
  pay: { payments, autopay, approval, next, then },
  reload,
}: {
  id: string;
  counted: boolean;
  pay: Pay;
  reload: ReturnType<typeof usePay>['reload'];
}) {
  const row = payments.find((p) => p.id === id);
  // Paid, and still no autopay with it: the bank decides about that by itself.
  const open = approval?.id === id ? approval : null;
  const waiting = open?.refused === false;
  useEffect(() => {
    if (!waiting) return undefined;
    // Most banks answer within seconds. After that the plan page says it.
    const timer = setInterval(() => reload({ background: true }), ASK_MS);
    const stop = setTimeout(() => clearInterval(timer), 60_000);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [waiting, reload]);
  const card = autopay && open === null ? cardText(autopay) : row && cardText(row);
  const after = next ?? then;
  return (
    <>
      <div role="status">
        <h2 className="text-headline">
          {row !== undefined
            ? counted
              ? `${rupees(row.paise)} paid`
              : 'You paid twice'
            : open === null
              ? 'Autopay is approved'
              : waiting
                ? 'Waiting for your bank'
                : 'Not approved by your bank'}
        </h2>
        {!counted && row !== undefined && (
          <p>This was paid already. We will send {rupees(row.paise)} back to you.</p>
        )}
        {open !== null && (
          <p>
            {row !== undefined && autopay === null && `Autopay is not on${waiting ? ' yet' : ''}. `}
            {approvalText(open)}
            {autopay !== null && ' Until then autopay goes on as before.'}
            {row === undefined && ' What you paid to confirm it goes back to you by itself.'}
          </p>
        )}
      </div>
      <Lines
        rows={[
          ...(row && counted ? [['For', forText(row)] as const] : []),
          ...(after
            ? [['Next payment', `${rupees(after.paise)} on ${dayText(after.on)}`] as const]
            : []),
          ...(card ? [['Card', card] as const] : []),
        ]}
      />
      <Button block onClick={() => void (window.location.hash = PLAN_HASH)}>
        Done
      </Button>
    </>
  );
}

function Receipt({ id }: { id: string }) {
  return (
    <Loaded title="Payment" back={PLAN_HASH}>
      {({ payments }) => {
        const row = payments.find((p) => p.id === id);
        if (row === undefined) return <Empty title="This payment is not here" />;
        const card = cardText(row);
        return (
          <>
            <h2 className="text-headline">{rupees(row.paise)}</h2>
            <Lines
              rows={[
                ['State', stateText(row)],
                ...(row.status === 'failed' ? [['Why', reasonText(row.reason)] as const] : []),
                ['Date', dayText(row.at)],
                ['For', forText(row)],
                ...(row.setupPaise > 0 && row.from !== null
                  ? [['Of this, setup', rupees(row.setupPaise)] as const]
                  : []),
                ...(card ? [['Card', card] as const] : []),
                ...(row.reference ? [['Payment number', row.reference] as const] : []),
              ]}
            />
          </>
        );
      }}
    </Loaded>
  );
}

/** On the plan page: the payments so far. */
export function PaymentList({ payments }: Pick<Pay, 'payments'>) {
  if (payments.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-title">Payments</h3>
      <ul aria-label="Payments" className={LIST}>
        {payments.map((p) => (
          <LinkRow
            key={p.id}
            href={`#/settings/plan/receipt/${p.id}`}
            title={`${rupees(p.paise)}, ${stateText(p)}`}
            note={`${dayText(p.at)}, for ${forText(p)}`}
          />
        ))}
      </ul>
    </section>
  );
}
