import { useServer } from '@flicker/dock-sdk/ui';
import { ChevronRight, Circle, CircleCheckBig } from 'lucide-react';
import { LIST, Page, ROW, RowText, Waiting } from '../base/parts';
import { doneText, SETUP_PATH, type SetupList, type SetupTask } from './data';
import { toRequest } from './preparing';
import { Questions } from './Questions';

/** What to do before the first guest. Also open while the request still waits. */
export default function SetupPage({ preparing }: { preparing: boolean }) {
  const { data, error, reload } = useServer<SetupList>(SETUP_PATH);
  // One frame before and after the approval, so that an answer half typed stays.
  return (
    <Page back={preparing ? null : '#/'}>
      {data ? (
        <>
          {preparing ? (
            <div className="rounded-md border border-secondary bg-secondary-container p-4 text-on-secondary-container">
              <p>Your request is being checked. Guests see nothing until you are approved.</p>
              <button type="button" className="min-h-touch underline" onClick={toRequest}>
                See your request
              </button>
            </div>
          ) : null}
          <section aria-labelledby="to-do" className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="to-do" className="text-title">
                {data.restaurant}
              </h2>
              <span className="text-on-surface-variant">{doneText(data.tasks)}</span>
            </div>
            <ul className={LIST}>
              {data.tasks.map((task) => (
                <Row key={task.href} task={task} />
              ))}
            </ul>
          </section>
          {data.steps.length > 0 && <Questions steps={data.steps} />}
        </>
      ) : (
        <Waiting error={error} retry={reload} />
      )}
    </Page>
  );
}

function Row({ task }: { task: SetupTask }) {
  const Icon = task.done ? CircleCheckBig : Circle;
  return (
    <li>
      <a href={task.href} className={ROW}>
        <Icon
          aria-hidden
          className={`size-6 shrink-0 ${task.done ? 'text-primary' : 'text-on-surface-variant'}`}
        />
        <RowText
          title={task.title}
          note={
            <>
              {task.done && <span className="sr-only">Done. </span>}
              {task.detail}
            </>
          }
        />
        <ChevronRight aria-hidden className="size-5 shrink-0 text-on-surface-variant" />
      </a>
    </li>
  );
}
