import { callServer, replacePage, useOnline, useServer } from '@flicker/dock-sdk/ui';
import { Hint, NeedsInternet, Problem, rupees, useWork, Waiting } from '@flicker/dock-sdk/counter';
import { Button, Field, PageHeader, useToast } from '@flicker/ui';
import { useState } from 'react';
import { addDays, AHEAD_DAYS, type Paid } from '../rules';
import {
  guestHref,
  isOpen,
  nameOf,
  options,
  PAID_NAMES,
  PATH,
  REASONS,
  today,
  type GuestView,
  type Plan,
} from './model';
import { LINE, LIST, Pick, Words } from './parts';
import { mealsText, timesText } from './words';

/** A plan for this guest, once they have paid. */
export function SellPage({ guestId }: { guestId: string }) {
  const plans = useServer<{ plans: Plan[] }>(`${PATH}/plans`);
  const who = useServer<{ guest: GuestView }>(`${PATH}/guests/${guestId}`);
  const guest = who.data?.guest;
  return (
    <>
      <PageHeader back={guestHref(guestId)} title="New plan" />
      {guest === undefined || plans.data === undefined ? (
        <Waiting
          error={who.error ?? plans.error}
          reload={() => {
            who.reload();
            plans.reload();
          }}
          what="the plans"
        />
      ) : (
        <Form
          guest={guest}
          plans={plans.data.plans.filter((one) => one.active)}
          reload={plans.reload}
        />
      )}
    </>
  );
}

function Form({
  guest,
  plans,
  reload,
}: {
  guest: GuestView;
  plans: readonly Plan[];
  reload: () => void;
}) {
  // After the plan they have now, so that no day is paid twice.
  const [now] = guest.passes.filter((one) => isOpen(one) && one.state !== 'paused').slice(-1);
  const next = now === undefined ? today() : addDays(now.lastDay, 1);
  const latest = addDays(today(), AHEAD_DAYS);
  const [planId, setPlanId] = useState(plans.length === 1 ? plans[0]?.id : undefined);
  const [firstDay, setFirstDay] = useState(next > latest ? today() : next);
  const [paidHow, setPaidHow] = useState<Paid>();
  const [id, setId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork(REASONS);
  const toast = useToast();
  const online = useOnline();
  const plan = plans.find((one) => one.id === planId);
  /** Something else is another sale. */
  const change = (set: () => void) => {
    set();
    setId(crypto.randomUUID());
  };
  const save = () =>
    void run(
      async () => {
        setProblem(undefined);
        await callServer(`${PATH}/passes`, {
          method: 'POST',
          body: {
            ...{ id, guestId: guest.guestId, planId, firstDay, paidHow },
            pricePaise: plan?.pricePaise,
          },
        });
        toast('Plan added');
        replacePage(guestHref(guest.guestId));
      },
      (words) => {
        setProblem(words);
        reload();
      },
    );
  if (plans.length === 0) return <Hint>No plan is sold right now.</Hint>;
  return (
    <>
      <NeedsInternet>No internet. A plan can be added when it is back.</NeedsInternet>
      <p className="text-title break-words">For {nameOf(guest)}</p>
      <ul aria-label="Plans" className={LIST}>
        {plans.map((one) => (
          <li key={one.id}>
            <label className={`${LINE} cursor-pointer`}>
              <input
                type="radio"
                name="plan"
                checked={one.id === planId}
                onChange={() => change(() => setPlanId(one.id))}
                className="size-5 shrink-0 accent-on-surface"
              />
              <Words
                name={one.name}
                under={`${mealsText(one.meals)} in ${one.days} days. ${timesText(one.times)}`}
                end={<span className="text-label-lg">{rupees(one.pricePaise)}</span>}
              />
            </label>
          </li>
        ))}
      </ul>
      <Field
        label="First day"
        type="date"
        min={today()}
        max={latest}
        value={firstDay}
        {...(now === undefined
          ? {}
          : { hint: 'The day after their plan now ends. Choose today if they need meals sooner.' })}
        onChange={(e) => change(() => setFirstDay(e.target.value))}
      />
      <Pick
        label="How they paid"
        value={paidHow}
        options={options(PAID_NAMES)}
        onChange={(value) => change(() => setPaidHow(value))}
      />
      <Problem text={problem} />
      <Button busy={busy} disabled={!online || !plan || !paidHow || firstDay === ''} onClick={save}>
        {plan ? `${rupees(plan.pricePaise)} is paid, add the plan` : 'Add the plan'}
      </Button>
      <Hint>Take the money first. It is not added to the bills or to the cash in the drawer.</Hint>
    </>
  );
}
