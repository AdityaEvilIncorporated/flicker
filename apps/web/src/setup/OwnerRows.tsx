import { useServer } from '@flicker/dock-sdk/ui';
import { LinkRow, LIST } from '../base/parts';
import { dayText, doneText, PLAN_PATH, SETUP_PATH, type Plan, type SetupList } from './data';

/** On the owner's Home: what is left to set up, and a trial that runs or has just ended. */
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
  if (!left && trials.length === 0) return null;
  return (
    <ul aria-label="Your restaurant" className={LIST}>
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
