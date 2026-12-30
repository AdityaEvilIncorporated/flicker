import { useServer } from '@flicker/dock-sdk/ui';
import { LinkRow, LIST } from '../base/parts';
import { rupees } from '../base-records/words';
import { dayText, doneText, PLAN_PATH, SETUP_PATH, type Plan, type SetupList } from './data';

/** On the owner's Home: what is due, what is left to set up, and a trial that runs or has ended. */
export function OwnerRows() {
  const setup = useServer<SetupList>(SETUP_PATH);
  const plan = useServer<Plan>(PLAN_PATH);
  const tasks = setup.data?.tasks ?? [];
  const left = tasks.some((t) => !t.done);
  const trials = (plan.data?.features ?? []).flatMap((f) => (f.trial ? [f.trial] : []));
  const [next] = trials
    .filter((t) => !t.over)
    .map((t) => t.endsAt)
    .sort();
  const due = plan.data?.due;
  const told = due != null && due.payBy !== null ? { ...due, payBy: due.payBy } : undefined;
  if (!left && trials.length === 0 && told === undefined) return null;
  return (
    <ul aria-label="Your restaurant" className={LIST}>
      {told && (
        <LinkRow
          href="#/settings/plan"
          title={told.readOnly ? 'Read-only until paid' : 'Payment due'}
          note={
            told.readOnly
              ? `${rupees(told.paise)} was due on ${dayText(told.from)}`
              : `Pay by ${dayText(told.payBy)}`
          }
        />
      )}
      {told?.readOnly && <LinkRow href="#/data" title="Download your data" />}
      {left && <LinkRow href="#/setup" title="Finish setting up" note={doneText(tasks)} />}
      {trials.length > 0 && (
        <LinkRow
          href="#/settings/plan"
          title={next === undefined ? 'Your trial has ended' : 'You are on a trial'}
          note={next === undefined ? 'See what comes next' : `Until ${dayText(next)}`}
        />
      )}
    </ul>
  );
}
