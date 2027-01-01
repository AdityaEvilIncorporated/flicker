import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, ErrorState, Loading, QrDisplay } from '@flicker/ui';
import { useEffect } from 'react';
import type { State, Time } from '../../rules';
import { mealsText, timesText, untilText } from '../words';

interface Answer {
  readonly restaurant: string;
  readonly plans: readonly {
    readonly name: string;
    readonly meals: number;
    readonly left: number;
    readonly times: readonly Time[];
    readonly firstDay: string;
    readonly lastDay: string;
    readonly state: State;
  }[];
}

/** `mine/<restaurant's code>/<guest's code>`: kept by the guest, and scanned by staff at each meal. */
export default function MineScreen({ rest }: ScreenProps) {
  const [place = '', guest = ''] = rest.split('/');
  const path = `/api/public/${encodeURIComponent(place)}/docks/meal-plans/guests/${encodeURIComponent(guest)}`;
  return <Mine key={path} path={path} />;
}

function Mine({ path }: { path: string }) {
  const { data, error, reload } = useServer<Answer>(path);
  useEffect(() => {
    if (data) document.title = data.restaurant;
  }, [data]);
  // Back from another app, or the phone was locked: a meal may have been used.
  useEffect(() => {
    const look = () => document.visibilityState === 'visible' && reload({ background: true });
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [reload]);

  if (error?.status === 404) {
    return <Empty title="This page is not here">Ask at the counter.</Empty>;
  }
  if (!data) {
    return error ? (
      <ErrorState
        title="Could not load your meals"
        action={<Button onClick={() => reload()}>Try again</Button>}
      >
        Check your internet, then try again.
      </ErrorState>
    ) : (
      <Loading />
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <h1 className="text-title break-words">{data.restaurant}</h1>
      {data.plans.length === 0 && <p>You have no meal plan now. Ask for one at the counter.</p>}
      {data.plans.map((plan, i) => (
        <section key={i} aria-label={plan.name} className="panel p-4">
          <p className="figure text-display">{mealsText(plan.left)} left</p>
          <h2 className="text-label-lg break-words">
            {plan.name}, {mealsText(plan.meals)}
          </h2>
          <p>{untilText(plan)}</p>
          <p className="text-on-surface-variant">{timesText(plan.times)}</p>
        </section>
      ))}
      <p>Show this code at the counter when you come to eat.</p>
      <QrDisplay value={window.location.href} label="Your code" />
    </div>
  );
}
