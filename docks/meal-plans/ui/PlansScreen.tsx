import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import {
  Hint,
  NeedsInternet,
  Problem,
  readRupees,
  rupees,
  useWork,
  Waiting,
  wholeNumber,
} from '@flicker/dock-sdk/counter';
import { Button, Checkbox, Empty, Field, PageHeader, Toggle, useToast } from '@flicker/ui';
import { useState } from 'react';
import { TIMES, type Time } from '../rules';
import { PATH, PLANS, REASONS, type Plan } from './model';
import { LINE, LIST, PAGE, Words } from './parts';
import { mealsText, timesText } from './words';

/** The list, a new plan at `plans/new`, or one to change. */
export default function PlansScreen({ canChange, rest }: ScreenProps) {
  const { data, error, reload } = useServer<{ plans: Plan[] }>(`${PATH}/plans`, { live: true });
  const plans = data?.plans;
  const plan = plans?.find((one) => one.id === rest);
  return (
    <div className={PAGE}>
      {plans === undefined ? (
        <Waiting error={error} reload={reload} what="the plans" />
      ) : rest === 'new' || plan !== undefined ? (
        <Form key={rest} plan={plan} canChange={canChange} />
      ) : (
        <List plans={plans} canChange={canChange} />
      )}
    </div>
  );
}

function List({ plans, canChange }: { plans: readonly Plan[]; canChange: boolean }) {
  return (
    <>
      <NeedsInternet>No internet. Plans can be changed when it is back.</NeedsInternet>
      {plans.length === 0 ? (
        <Empty title="No plan yet">
          A plan is a number of meals that a guest pays for ahead and uses one by one.
        </Empty>
      ) : (
        <ul aria-label="Plans" className={LIST}>
          {plans.map((one) => (
            <li key={one.id}>
              <a href={`${PLANS}/${one.id}`} className={LINE}>
                <Words
                  name={one.name}
                  under={`${mealsText(one.meals)} in ${one.days} days. ${timesText(one.times)}`}
                  end={one.active ? rupees(one.pricePaise) : 'Not sold'}
                />
              </a>
            </li>
          ))}
        </ul>
      )}
      {canChange && (
        <Button onClick={() => void (window.location.hash = `${PLANS}/new`)}>Add a plan</Button>
      )}
    </>
  );
}

const TIME_LABELS: Record<Time, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
};

function Form({ plan, canChange }: { plan: Plan | undefined; canChange: boolean }) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [id] = useState(() => plan?.id ?? crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  const [form, setForm] = useState({
    name: plan?.name ?? '',
    meals: String(plan?.meals ?? 30),
    days: String(plan?.days ?? 30),
    price: plan ? String(plan.pricePaise / 100) : '',
    times: plan?.times ?? (['lunch'] as readonly Time[]),
    active: plan?.active ?? true,
  });
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  const meals = wholeNumber(form.meals, 1, 400);
  const days = wholeNumber(form.days, 1, 366);
  const typed = form.price.trim() === '' ? undefined : readRupees(form.price);
  const pricePaise =
    typed !== undefined && typed >= 100 && typed <= 100_000_000 ? typed : undefined;
  const ok = form.name.trim() !== '' && meals && days && pricePaise && form.times.length > 0;
  const off = !canChange || !online || busy;
  const save = () =>
    void run(async () => {
      setProblem(undefined);
      const { name, times, active } = form;
      await callServer(`${PATH}/plans`, {
        method: 'POST',
        body: { id, name: name.trim(), times, active, meals, days, pricePaise },
      });
      toast('Saved');
      window.location.hash = PLANS;
    }, setProblem);
  return (
    <>
      <PageHeader back={PLANS} title={plan?.name ?? 'New plan'} />
      <NeedsInternet>No internet. Plans can be changed when it is back.</NeedsInternet>
      <Field
        label="Name"
        placeholder="Monthly lunch"
        autoComplete="off"
        maxLength={60}
        value={form.name}
        disabled={off}
        onChange={(e) => set({ name: e.target.value })}
      />
      <div className="grid grid-cols-2 gap-4">
        <Field
          label="Meals"
          inputMode="numeric"
          autoComplete="off"
          maxLength={3}
          value={form.meals}
          disabled={off}
          error={meals === undefined ? 'From 1 to 400' : undefined}
          onChange={(e) => set({ meals: e.target.value })}
        />
        <Field
          label="Good for days"
          inputMode="numeric"
          autoComplete="off"
          maxLength={3}
          value={form.days}
          disabled={off}
          error={days === undefined ? 'From 1 to 366' : undefined}
          onChange={(e) => set({ days: e.target.value })}
        />
      </div>
      <fieldset>
        <legend className="text-label">For which meals</legend>
        {TIMES.map((time) => (
          <Checkbox
            key={time}
            label={TIME_LABELS[time]}
            checked={form.times.includes(time)}
            disabled={off}
            onChange={(on) =>
              set({
                times: TIMES.filter((one) => (one === time ? on : form.times.includes(one))),
              })
            }
          />
        ))}
        {form.times.length === 0 && <Problem text="Choose at least one." />}
      </fieldset>
      <Field
        label="Price"
        prefix="₹"
        inputMode="decimal"
        autoComplete="off"
        maxLength={10}
        value={form.price}
        disabled={off}
        error={
          form.price.trim() !== '' && pricePaise === undefined ? 'From ₹1 to ₹10,00,000' : undefined
        }
        {...(pricePaise && meals && meals > 1
          ? { hint: `About ${rupees(Math.round(pricePaise / meals / 100) * 100)} for each meal` }
          : {})}
        onChange={(e) => set({ price: e.target.value })}
      />
      <Toggle
        label="Sell this plan"
        checked={form.active}
        disabled={off}
        onChange={(active) => set({ active })}
      />
      <Problem text={problem} />
      {canChange && (
        <Button busy={busy} disabled={off || !ok} onClick={save}>
          Save
        </Button>
      )}
      {plan && <Hint>Guests who paid already keep the plan as they bought it.</Hint>}
    </>
  );
}
