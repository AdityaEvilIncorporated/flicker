import { useServer } from '@flicker/dock-sdk/ui';
import { Button } from '@flicker/ui';
import { LIST, Page, Waiting } from '../base/parts';
import { rupees } from '../rupees';
import { Autopay } from '../pay/Autopay';
import {
  approvalText,
  autopayWays,
  daysText,
  isCovered,
  PAY_HASH,
  reasonText,
  usePay,
  type Pay,
} from '../pay/data';
import { PaymentList } from '../pay/PayPages';
import { dayText, PLAN_PATH, type Plan } from './data';

/** What the restaurant has, whether that is a trial, until when, and what comes next. */
export function PlanPage() {
  const { data, error, reload } = useServer<Plan>(PLAN_PATH);
  const { pay, none, reload: reloadPay } = usePay();
  if (!data) {
    return (
      <Page title="Your plan">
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
    <Page title="Your plan">
      {(pay?.failed || (due !== null && (due.payBy !== null || !(pay && isCovered(pay))))) && (
        <div
          role="status"
          className="rounded bg-secondary-container p-4 text-on-secondary-container"
        >
          <p className="text-title">
            {pay?.failed
              ? `${rupees(pay.failed.paise)} could not be taken`
              : due &&
                (due.payBy === null
                  ? `${rupees(due.paise)} is due`
                  : `${rupees(due.paise)} was due on ${dayText(due.from)}`)}
          </p>
          {pay?.failed && <p>{failedText(pay.failed)}</p>}
          {due !== null && (
            <p>
              {due.readOnly
                ? 'Your paid features are read-only until paid. You can see and download everything and finish what is open.'
                : due.payBy === null
                  ? `From ${dayText(due.from)}. You have at least 7 days to pay.`
                  : `Pay by ${dayText(due.payBy)}. After that your paid features are read-only until paid.`}
            </p>
          )}
          {due !== null && (none || (pay && !canPay(pay))) && (
            <p>You cannot pay online yet. We will write to you about how to pay.</p>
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
      {due === null && (
        <p className="text-on-surface-variant">Nothing is charged before you agree to it.</p>
      )}
    </Page>
  );
}

const failedText = ({ reason, tries }: NonNullable<Pay['failed']>) =>
  `${reasonText(reason)} ${tries.length > 0 ? `We try again on ${daysText(tries)}.` : 'We do not try again by ourselves.'}`;

const canPay = (pay: Pay) => pay.ways.once || autopayWays(pay).length > 0;

/** What the owner can do about a payment: pay it, choose autopay, or nothing when autopay does it. */
function PayNow({ pay }: { pay: Pay }) {
  const { now, ways, failed, autopay, approval, charging } = pay;
  const go = (to: string) => () => void (window.location.hash = to);
  if (charging) return <p>Your payment is being checked. Please do not pay again.</p>;
  if (failed) {
    return (
      <div className="flex flex-wrap gap-3">
        {now && ways.once && <Button onClick={go(PAY_HASH)}>Pay {rupees(now.paise)}</Button>}
        {ways.card && (
          <Button look="secondary" onClick={go(`${PAY_HASH}/card`)}>
            Use another card
          </Button>
        )}
      </div>
    );
  }
  const covered = isCovered(pay);
  const offer = autopay === null && autopayWays(pay).length > 0;
  const open = autopay === null ? approval : null;
  if (!offer && open === null && !(now && ways.once)) return null;
  return (
    <div className="flex flex-col gap-3">
      {open && (
        <p role="status">
          Autopay is not on{open.refused ? '' : ' yet'}. {approvalText(open)}
        </p>
      )}
      {now && ways.once && (
        <Button block look={covered ? 'secondary' : 'primary'} onClick={go(PAY_HASH)}>
          {covered ? `Pay ${rupees(now.paise)} yourself now` : `Pay ${rupees(now.paise)}`}
        </Button>
      )}
      {offer && (
        <Button
          block
          look={now && !ways.once ? 'primary' : 'secondary'}
          onClick={go(`${PAY_HASH}/autopay`)}
        >
          Turn on autopay
        </Button>
      )}
    </div>
  );
}

const setupText = (paise: number, paidPaise: number) => {
  if (paidPaise >= paise) return `${rupees(paise)}, paid`;
  return paidPaise > 0 ? `${rupees(paidPaise)} of ${rupees(paise)} paid` : rupees(paise);
};
const perMonth = (paise: number) => (paise === 0 ? 'Free' : `${rupees(paise)} a month`);
