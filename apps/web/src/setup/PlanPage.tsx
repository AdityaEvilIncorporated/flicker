import { useServer } from '@flicker/dock-sdk/ui';
import { LIST, Page, Waiting } from '../base/parts';
import { rupees } from '../base-records/words';
import { dayText, PLAN_PATH, type Plan } from './data';

/** What the restaurant has, whether that is a trial, until when, and what comes next. */
export function PlanPage() {
  const { data, error, reload } = useServer<Plan>(PLAN_PATH);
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
      {due !== null && due.payBy !== null && (
        <div
          role="status"
          className="rounded-md border border-secondary bg-secondary-container p-4 text-on-secondary-container"
        >
          <p className="text-title">
            {rupees(due.paise)} was due on {dayText(due.from)}
          </p>
          <p>
            {due.readOnly
              ? 'Your paid features are read-only until paid. You can see and download everything and finish what is open.'
              : `Pay by ${dayText(due.payBy)}. After that your paid features are read-only until paid.`}
          </p>
        </div>
      )}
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

const setupText = (paise: number, paidPaise: number) => {
  if (paidPaise >= paise) return `${rupees(paise)}, paid`;
  return paidPaise > 0 ? `${rupees(paidPaise)} of ${rupees(paise)} paid` : rupees(paise);
};
const perMonth = (paise: number) => (paise === 0 ? 'Free' : `${rupees(paise)} a month`);
