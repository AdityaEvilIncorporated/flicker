import { useServer } from '@flicker/dock-sdk/ui';
import { Button } from '@flicker/ui';
import { LIST, Page, Waiting } from '../base/parts';
import { rupees } from '../base-records/words';
import { Autopay } from '../pay/Autopay';
import { daysText, PAY_HASH, reasonText, usePay, type Pay } from '../pay/data';
import { PaymentList } from '../pay/PayPages';
import { dayText, PLAN_PATH, type Plan } from './data';

/** What the restaurant has, whether that is a trial, until when, and what comes next. */
export function PlanPage() {
  const { data, error, reload } = useServer<Plan>(PLAN_PATH);
  const { pay, reload: reloadPay } = usePay();
  if (!data) {
    return (
      <Page>
        <Waiting error={error} retry={reload} />
      </Page>
    );
  }
  const { features, monthPaise, offeredPaise, setup, afterTrialPaise, paidUntil, due } = data;
  const trial = features.some((f) => f.trial?.over === false);
  const over = features.some((f) => f.trial?.over === true);
  const lines: [string, string][] = [
    ...(setup.paise > 0
      ? [['Setup, once', setupText(setup.paise, setup.paidPaise)] as [string, string]]
      : []),
    ...(setup.offeredPaise !== null
      ? [['Setup, once you agree', rupees(setup.offeredPaise)] as [string, string]]
      : []),
    ...(monthPaise !== null
      ? [
          [trial || over || offeredPaise !== null ? 'Now' : 'Your price', perMonth(monthPaise)] as [
            string,
            string,
          ],
        ]
      : []),
    ...(offeredPaise !== null
      ? [['Once you agree', perMonth(offeredPaise)] as [string, string]]
      : []),
    ...(trial || over
      ? [['If you keep everything after the trial', perMonth(afterTrialPaise)] as [string, string]]
      : []),
    ...(paidUntil !== null ? [['Paid until', dayText(paidUntil)] as [string, string]] : []),
  ];
  return (
    <Page>
      <h2 className="text-title">Your plan</h2>
      {(pay?.failed || (due !== null && due.payBy !== null)) && (
        <div
          role="status"
          className="rounded-md border border-secondary bg-secondary-container p-4 text-on-secondary-container"
        >
          <p className="text-title">
            {pay?.failed
              ? `${rupees(pay.failed.paise)} could not be taken`
              : due && `${rupees(due.paise)} was due on ${dayText(due.from)}`}
          </p>
          {pay?.failed && <p>{failedText(pay.failed)}</p>}
          {due !== null && due.payBy !== null && (
            <p>
              {due.readOnly
                ? 'Your paid features are read-only until paid. You can see and download everything and finish what is open.'
                : `Pay by ${dayText(due.payBy)}. After that your paid features are read-only until paid.`}
            </p>
          )}
        </div>
      )}
      {pay && <PayNow pay={pay} />}
      <ul aria-label="Features" className={LIST}>
        {features.map(({ dockId, name, trial: t, lastDay }) => (
          <li key={dockId} className="flex min-h-14 items-center justify-between gap-3 px-4 py-2">
            <span className="text-title">{name}</span>
            <span className="text-right text-on-surface-variant">
              {lastDay !== null
                ? `Ends ${dayText(lastDay)}`
                : t === null
                  ? 'In your plan'
                  : `${t.over ? 'Trial ended' : 'Trial until'} ${dayText(t.endsAt)}`}
            </span>
          </li>
        ))}
      </ul>
      <dl className={LIST}>
        {lines.map(([name, value]) => (
          <div key={name} className="flex min-h-14 items-center justify-between gap-3 px-4 py-2">
            <dt>{name}</dt>
            <dd className="shrink-0 text-right text-title">{value}</dd>
          </div>
        ))}
      </dl>
      {pay && <Autopay pay={pay} reload={reloadPay} />}
      {pay && <PaymentList payments={pay.payments} />}
      {(trial || over) && (
        <p>
          When a trial ends, that feature takes no new work. What you saved stays and can be read.
          Tell us if you want to keep it.
        </p>
      )}
      {due?.payBy == null && (
        <p className="text-on-surface-variant">Nothing is charged before you agree to it.</p>
      )}
    </Page>
  );
}

const failedText = ({ reason, tries }: NonNullable<Pay['failed']>) =>
  `${reasonText(reason)} ${tries.length > 0 ? `We try again on ${daysText(tries)}.` : 'We do not try again by ourselves.'}`;

/** The one main action of the page, when there is something to pay or a way to pay to choose. */
function PayNow({ pay: { now, ways, failed, autopay, charging } }: { pay: Pay }) {
  const go = (to: string) => () => void (window.location.hash = to);
  if (charging) return <p>Your payment is being checked. Please do not pay again.</p>;
  if (failed) {
    return (
      <div className="flex flex-wrap gap-3">
        {now && ways.once && <Button onClick={go(PAY_HASH)}>Pay now</Button>}
        {ways.card && (
          <Button look="secondary" onClick={go(`${PAY_HASH}/card`)}>
            Use another card
          </Button>
        )}
      </div>
    );
  }
  if (autopay !== null && !autopay.tooLow && !autopay.paused) return null;
  if (now && (ways.once || ways.card || ways.upi)) {
    return (
      <Button block onClick={go(PAY_HASH)}>
        Pay {rupees(now.paise)}
      </Button>
    );
  }
  return autopay === null && (ways.card || ways.upi) ? (
    <Button block look="secondary" onClick={go(PAY_HASH)}>
      Set up autopay
    </Button>
  ) : null;
}

const setupText = (paise: number, paidPaise: number) => {
  if (paidPaise >= paise) return `${rupees(paise)}, paid`;
  return paidPaise > 0 ? `${rupees(paidPaise)} of ${rupees(paise)} paid` : rupees(paise);
};
const perMonth = (paise: number) => (paise === 0 ? 'Free' : `${rupees(paise)} a month`);
