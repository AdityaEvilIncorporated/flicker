import { useServer } from '@flicker/dock-sdk/ui';
import { LinkRow, LIST } from '../base/parts';
import { usePageHead } from '@flicker/ui';
import { isCovered, usePay } from '../pay/data';
import { rupees } from '../rupees';
import { dayText, PLAN_PATH, SETUP_PATH, type Plan, type SetupList } from './data';

/** On the owner's Home: what is due, what is left to set up, and a trial that runs or has ended. */
export function OwnerRows() {
  const setup = useServer<SetupList>(SETUP_PATH);
  const plan = useServer<Plan>(PLAN_PATH);
  const tasks = setup.data?.tasks ?? [];
  const todo = tasks.find((t) => !t.done);
  const trials = (plan.data?.features ?? []).flatMap((f) => (f.trial ? [f.trial] : []));
  const [next] = trials
    .filter((t) => !t.over)
    .map((t) => t.endsAt)
    .sort();
  const due = plan.data?.due;
  const told = due != null && due.payBy !== null ? { ...due, payBy: due.payBy } : undefined;
  usePageHead({ title: plan.data?.restaurant });
  return (
    <>
      {trials.length > 0 && (
        <p className="text-on-surface-variant">
          {next === undefined ? 'Your trial has ended. ' : `On trial until ${dayText(next)}. `}
          <a href="#/settings/plan" className="font-semibold text-on-surface underline">
            Your plan
          </a>
        </p>
      )}
      {due != null && due.payBy === null && <NotYetTold paise={due.paise} />}
      {told && (
        <ul aria-label="Payment" className={LIST}>
          <LinkRow
            href="#/settings/plan"
            title={told.readOnly ? 'Read-only until paid' : 'Payment due'}
            note={
              told.readOnly
                ? `${rupees(told.paise)} was due on ${dayText(told.from)}`
                : `Pay by ${dayText(told.payBy)}`
            }
          />
          {told.readOnly && <LinkRow href="#/data" title="Download your data" />}
        </ul>
      )}
      {todo && (
        <a
          href="#/setup"
          className="flex min-h-16 items-center justify-between gap-4 rounded-lg bg-primary px-4 py-3 text-on-primary"
        >
          <span>
            <span className="block text-title">Finish setting up</span>
            <span className="block">
              Next: {todo.title.charAt(0).toLowerCase() + todo.title.slice(1)}
            </span>
          </span>
          <span className="shrink-0 text-label-lg">
            {tasks.filter((t) => t.done).length} of {tasks.length}
          </span>
        </a>
      )}
    </>
  );
}

/** Due, and no email went out yet. Nothing to do when autopay takes it. */
function NotYetTold({ paise }: { paise: number }) {
  const { pay, none } = usePay();
  if (!none && (pay === undefined || isCovered(pay) || pay.charging)) return null;
  return (
    <ul aria-label="Payment" className={LIST}>
      <LinkRow href="#/settings/plan" title="Payment due" note={`${rupees(paise)} for your plan`} />
    </ul>
  );
}
