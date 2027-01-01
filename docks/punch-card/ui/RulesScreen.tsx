import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import {
  CARD,
  Hint,
  NeedsInternet,
  Problem,
  readRupees,
  useWork,
  Waiting,
  wholeNumber,
} from '@flicker/dock-sdk/counter';
import { Button, Field, Toggle, useToast } from '@flicker/ui';
import { useState } from 'react';
import { Dots, THEME_NAMES, themeClass, type Theme } from './look';
import { PATH, stampsText, type Rules } from './model';
import { REASONS } from './reasons';

export default function RulesScreen({ canChange }: ScreenProps) {
  const { data, error, reload } = useServer<{ rules: Rules | null }>(`${PATH}/rules`);
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <NeedsInternet>No internet. Changing the card needs a connection.</NeedsInternet>
      {data ? (
        <Form key={data.rules?.rulesId} rules={data.rules} canChange={canChange} reload={reload} />
      ) : (
        <Waiting error={error} reload={reload} what="the rules" />
      )}
    </div>
  );
}

const inRupees = (paise: number | null | undefined) =>
  paise === null || paise === undefined ? '' : String(paise / 100);

function Form({
  rules,
  canChange,
  reload,
}: {
  rules: Rules | null;
  canChange: boolean;
  reload: () => void;
}) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  const [form, setForm] = useState({
    active: rules?.active ?? true,
    stamps: String(rules?.stampsNeeded ?? 5),
    reward: rules?.reward ?? '',
    hasLeast: rules ? rules.minSpendPaise !== null : false,
    least: inRupees(rules?.minSpendPaise),
    ends: rules ? rules.rewardDays !== null : false,
    days: String(rules?.rewardDays ?? 30),
    hasTreat: rules ? rules.birthday !== null : false,
    treat: rules?.birthday?.reward ?? '',
    treatDays: String(rules?.birthday?.days ?? 7),
    theme: (rules?.theme ?? 'leaf') as Theme,
  });
  const set = (changes: Partial<typeof form>) => {
    setForm({ ...form, ...changes });
    // Other rules are another change.
    setId(crypto.randomUUID());
  };
  const stampsNeeded = wholeNumber(form.stamps, 2, 50);
  const least = form.hasLeast ? readRupees(form.least) : null;
  const rewardDays = form.ends ? wholeNumber(form.days, 1, 3650) : null;
  const treatDays = form.hasTreat ? wholeNumber(form.treatDays, 1, 31) : 1;
  const ok =
    stampsNeeded !== undefined &&
    form.reward.trim() !== '' &&
    least !== undefined &&
    least !== 0 &&
    rewardDays !== undefined &&
    treatDays !== undefined &&
    (!form.hasTreat || form.treat.trim() !== '');
  const off = !canChange || !online || busy;
  const number = (words: string | undefined, bad: boolean) => (bad ? words : undefined);

  const save = () =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/rules`, {
        method: 'POST',
        body: {
          id,
          active: form.active,
          stampsNeeded,
          reward: form.reward.trim(),
          minSpendPaise: least,
          rewardDays,
          birthday: form.hasTreat ? { reward: form.treat.trim(), days: treatDays } : null,
          theme: form.theme,
        },
      });
      toast('Saved');
      setId(crypto.randomUUID());
      reload();
    }, setProblem);

  return (
    <>
      <div className={`${themeClass(form.theme)} flex flex-col gap-3`}>
        <p className="text-title">{form.reward.trim() || 'Your reward'}</p>
        <Dots stamps={2} needed={stampsNeeded ?? 5} />
        <p>for {stampsText(stampsNeeded ?? 5)}</p>
      </div>
      <div role="group" aria-label="Look of the card" className="grid grid-cols-4 gap-2">
        {(Object.keys(THEME_NAMES) as Theme[]).map((theme) => (
          <button
            key={theme}
            type="button"
            aria-pressed={form.theme === theme}
            disabled={off}
            onClick={() => set({ theme })}
            className={`min-h-touch rounded-md border px-2 text-label-lg ${
              form.theme === theme
                ? 'border-primary bg-primary-container text-on-primary-container'
                : 'border-outline bg-surface-bright'
            }`}
          >
            {THEME_NAMES[theme]}
          </button>
        ))}
      </div>
      <Field
        label="Stamps for a reward"
        inputMode="numeric"
        autoComplete="off"
        maxLength={2}
        value={form.stamps}
        disabled={off}
        error={number('Type a number from 2 to 50.', stampsNeeded === undefined)}
        onChange={(e) => set({ stamps: e.target.value })}
      />
      <Field
        label="The reward"
        placeholder="A free filter coffee"
        autoComplete="off"
        maxLength={120}
        value={form.reward}
        disabled={off}
        hint="Anyone with the address of a card can read this."
        onChange={(e) => set({ reward: e.target.value })}
      />
      <div className={`${CARD} *:px-3`}>
        <Toggle
          label="Give stamps"
          hint="Switched off, earned rewards can still be used."
          checked={form.active}
          disabled={off}
          onChange={(active) => set({ active })}
        />
        <Toggle
          label="Only from a smallest bill"
          checked={form.hasLeast}
          disabled={off}
          onChange={(hasLeast) => set({ hasLeast })}
        />
        <Toggle
          label="Rewards end after some days"
          checked={form.ends}
          disabled={off}
          onChange={(ends) => set({ ends })}
        />
        <Toggle
          label="Birthday treat"
          checked={form.hasTreat}
          disabled={off}
          onChange={(hasTreat) => set({ hasTreat })}
        />
      </div>
      {form.hasLeast && (
        <Field
          label="Smallest bill for a stamp"
          prefix="₹"
          inputMode="decimal"
          autoComplete="off"
          value={form.least}
          disabled={off}
          onChange={(e) => set({ least: e.target.value })}
        />
      )}
      {form.ends && (
        <Field
          label="Days to use a reward"
          inputMode="numeric"
          autoComplete="off"
          maxLength={4}
          value={form.days}
          disabled={off}
          error={number('Type a number from 1 to 3650.', rewardDays === undefined)}
          onChange={(e) => set({ days: e.target.value })}
        />
      )}
      {form.hasTreat && (
        <>
          <Field
            label="The birthday treat"
            placeholder="A free dessert"
            autoComplete="off"
            maxLength={120}
            value={form.treat}
            disabled={off}
            onChange={(e) => set({ treat: e.target.value })}
          />
          <Field
            label="Days from the birthday to use it"
            inputMode="numeric"
            autoComplete="off"
            maxLength={2}
            value={form.treatDays}
            disabled={off}
            error={number('Type a number from 1 to 31.', treatDays === undefined)}
            onChange={(e) => set({ treatDays: e.target.value })}
          />
        </>
      )}
      <Problem text={problem} />
      {canChange && (
        <Button busy={busy} disabled={off || !ok} onClick={save}>
          Save
        </Button>
      )}
      <Hint>Rewards that guests have already stay as they are.</Hint>
    </>
  );
}
