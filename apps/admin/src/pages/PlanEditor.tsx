import { FEATURES, featuresNeededBy, whyItWaits } from '@flicker/schemas';
import { Button, Checkbox, Dialog, Field, Select } from '@flicker/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { useLoad, wordsFor } from '../api';
import { Panel } from '../parts';
import {
  checkChoices,
  checkSetup,
  choose,
  isChanged,
  mayAdd,
  startChoices,
  startPrice,
  type Choice,
  type SentLine,
} from '../plan';
import type { Kind, Line, ListPrice, Me, SetupListPrice } from '../types';
import { count, day, daysAfter, endOfMonth, featureName, rupees, today } from '../words';

const KINDS: { value: Kind; label: string }[] = [
  { value: 'paid', label: 'Paid' },
  { value: 'trial', label: 'Trial' },
  { value: 'free', label: 'Free' },
];

/** The server's limit. */
const REMOVAL_DAYS_MAX = 400;

export type PlanEditorProps = {
  me: Me;
  restaurant: string;
  lines: Line[];
  list: ListPrice[];
  /** What the restaurant has. Left out for a new one, which starts at the starting price. */
  setup?: { pricePaise: number; paidPaise: number };
  setupList: SetupListPrice;
  stopped?: string[];
  /** Shown above the button, for what else is saved with the plan. */
  more?: ReactNode;
  /** False while something in `more` is missing. */
  ready?: boolean;
  /** What the owner asked for at signup. */
  asked?: string[];
  /** On the button. The same words head the last check before saving. */
  action: string;
  busy: boolean;
  /** Of a restaurant that is open already, so its unfinished work can be shown. */
  restaurantId?: string;
  /** Resolves to true once it is saved. `openSeen` is the unfinished work that was on screen. */
  onSave: (
    lines: SentLine[],
    openSeen: Record<string, number>,
    setupPaise: number,
  ) => Promise<boolean>;
  /** Takes features away after a day, or with null keeps them after all. */
  onRemove?: (dockIds: string[], lastDay: string | null) => Promise<boolean>;
};

/** The restaurant's own price sheet: each feature Paid, Trial or Free, with its price. */
export function PlanEditor(props: PlanEditorProps) {
  const {
    me,
    restaurant,
    lines,
    list,
    setup,
    setupList,
    stopped = [],
    asked = [],
    action,
    busy,
    onSave,
    onRemove,
  } = props;
  const boss = me.level === 'superadmin';
  const mayPrice = boss || me.mayChangePrices;
  const known = { lines, list, asked };
  const [choices, setChoices] = useState(() => startChoices(me, known));
  const setupNow = setup ?? { pricePaise: 0, paidPaise: 0 };
  const [setupPrice, setSetupPrice] = useState(() =>
    startPrice(setup?.pricePaise ?? setupList?.pricePaise ?? (mayPrice ? null : 0)),
  );
  const [asking, setAsking] = useState(false);
  const [openSeen, setOpenSeen] = useState<Record<string, number>>();
  const [looks, setLooks] = useState(0);

  const checked = checkChoices(me, choices, known);
  const wantedSetup = checkSetup(me, setupPrice, setupNow, setupList);
  const missing = [
    ...checked.missing.map(featureName),
    ...(setupPrice.trim() === '' ? ['Setup'] : []),
  ];
  const setupChanged = wantedSetup.pricePaise !== setupNow.pricePaise;
  const mayRemove = mayPrice;
  const removed = lines.filter((l) => !choices[l.dockId]?.chosen).map((l) => l.dockId);
  const [when, setWhen] = useState<'day' | 'now'>('day');
  const [lastDay, setLastDay] = useState(() => endOfMonth(today()));
  /** Only a removal by itself can wait for a day. Anything else applies at once. */
  const onlyRemoval =
    onRemove !== undefined &&
    removed.length > 0 &&
    !setupChanged &&
    !isChanged(
      lines.filter((l) => !removed.includes(l.dockId)),
      checked.lines,
    );
  const later = onlyRemoval && when === 'day';
  const dayFits = lastDay >= today() && lastDay <= daysAfter(today(), REMOVAL_DAYS_MAX);
  const names = removed.map(featureName).join(' and ');
  const mustLook = props.restaurantId !== undefined && removed.length > 0;
  const ask = () => {
    setOpenSeen(undefined);
    setAsking(true);
  };
  const before = lines.filter((l) => l.kind === 'paid').reduce((sum, l) => sum + l.pricePaise, 0);
  const canSave =
    checked.lines.length > 0 || lines.length > 0
      ? missing.length === 0 &&
        Object.keys(checked.errors).length === 0 &&
        wantedSetup.error === undefined &&
        (setupChanged || isChanged(lines, checked.lines))
      : false;
  const shown = FEATURES.filter(
    ({ dockId }) =>
      lines.some((l) => l.dockId === dockId) ||
      asked.includes(dockId) ||
      mayAdd(
        me,
        list.find((l) => l.dockId === dockId),
      ),
  );

  const row = (dockId: string, name: string, needs: readonly string[] | undefined): ReactNode => {
    const choice = choices[dockId];
    if (choice === undefined) return null;
    const line = lines.find((l) => l.dockId === dockId);
    const listed = list.find((l) => l.dockId === dockId);
    const set = (change: Partial<Choice>) =>
      setChoices((all) => ({ ...all, [dockId]: { ...choice, ...change } }));
    const ready = mayAdd(me, listed);
    const mayTry = boss || (me.trialDaysMax > 0 && line?.trialEndsAt == null);
    // What was agreed changes only with the right to change prices.
    const kinds = KINDS.filter(
      ({ value }) =>
        value === choice.kind ||
        ((line === undefined || mayPrice) &&
          (value === 'paid' || (value === 'trial' && mayTry) || (value === 'free' && boss))),
    );
    const hints = [
      ...(listed?.pricePaise != null ? [`Starts at ${rupees(listed.pricePaise)}`] : []),
      ...(asked.includes(dockId) ? ['Asked for'] : []),
      ...(line === undefined && !ready ? [whyItWaits(dockId) ?? 'Coming soon'] : []),
      ...(listed?.release === 'beta' ? ['Beta'] : []),
      ...(needs ? [`Needs ${needs.map(featureName).join(', ')}`] : []),
      ...(line?.trialEndsAt != null
        ? [
            new Date(line.trialEndsAt) > new Date()
              ? `Trial until ${day(line.trialEndsAt)}`
              : `Trial ended ${day(line.trialEndsAt)}, now read-only`,
          ]
        : []),
      ...(line?.lastDay != null ? [`Ends ${day(line.lastDay)}`] : []),
      ...(line !== undefined && !line.on ? ['Switched off by the restaurant'] : []),
      ...(stopped.includes(dockId) ? ['Stopped for everyone'] : []),
    ];
    return (
      <li key={dockId} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-start sm:gap-4">
        <Checkbox
          className="grow"
          label={name}
          hint={hints.join(', ')}
          checked={choice.chosen}
          disabled={line !== undefined ? !mayRemove : !ready}
          onChange={(chosen) => setChoices((all) => choose(all, dockId, chosen))}
        />
        {choice.chosen && (
          <div className="flex flex-wrap items-end gap-2 pl-9 sm:flex-nowrap sm:pl-0">
            <Select
              label={`${name}: how it is given`}
              hideLabel
              className="w-28"
              value={choice.kind}
              options={kinds}
              onChange={(kind) => set({ kind })}
            />
            {choice.kind === 'trial' && (
              <Field
                label="Days"
                className="w-20"
                inputMode="numeric"
                aria-label={`${name}: days of trial`}
                placeholder={line?.kind === 'trial' ? 'Keep' : ''}
                value={choice.days}
                onChange={(e) => set({ days: e.target.value.trim() })}
              />
            )}
            {choice.kind !== 'free' && (
              <Field
                label={choice.kind === 'trial' ? 'Then a month' : 'A month'}
                className="w-32"
                prefix="₹"
                inputMode="decimal"
                aria-label={`${name}: price a month`}
                readOnly={!mayPrice}
                value={choice.price}
                onChange={(e) => set({ price: e.target.value })}
              />
            )}
          </div>
        )}
        {line?.lastDay != null && choice.chosen && mayRemove && onRemove && (
          <Button
            look="secondary"
            className="self-start sm:self-end"
            busy={busy}
            aria-label={`Keep ${name}`}
            onClick={() => {
              // What it needs must stay too.
              const all = [dockId, ...featuresNeededBy(dockId)];
              const ending = all.filter((id) => lines.some((l) => l.dockId === id && l.lastDay));
              void onRemove(ending, null);
            }}
          >
            Keep
          </Button>
        )}
        {checked.errors[dockId] && (
          <p role="alert" className="pl-9 text-label sm:w-32 sm:shrink-0 sm:self-center sm:pl-0">
            {checked.errors[dockId]}
          </p>
        )}
      </li>
    );
  };

  const total = (
    <dl className="flex flex-col gap-1">
      {wantedSetup.pricePaise !== null && (setupChanged || wantedSetup.pricePaise > 0) && (
        <div className="flex justify-between gap-4">
          <dt>Setup, once</dt>
          <dd>{wantedSetup.pricePaise > 0 ? rupees(wantedSetup.pricePaise) : 'None'}</dd>
        </div>
      )}
      {lines.length > 0 && (
        <div className="flex justify-between gap-4 text-on-surface-variant">
          <dt>Now</dt>
          <dd>{rupees(before)} a month</dd>
        </div>
      )}
      <div className="flex justify-between gap-4 text-title">
        <dt>{lines.length > 0 ? 'New total' : 'Each month'}</dt>
        <dd>
          {rupees(checked.nowPaise)}
          {lines.length > 0 && ' a month'}
        </dd>
      </div>
      {checked.afterTrialsPaise !== checked.nowPaise && (
        <div className="flex justify-between gap-4 text-on-surface-variant">
          <dt>After trials</dt>
          <dd>{rupees(checked.afterTrialsPaise)} a month</dd>
        </div>
      )}
    </dl>
  );

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[1fr_18rem]">
      <div className="flex flex-col gap-4">
        <Panel title="Features and prices">
          {shown.length === 0 ? (
            <p>No feature is released yet. Say which ones are live under Prices first.</p>
          ) : (
            <ul className="divide-y divide-outline-variant">
              {shown.map((f) => row(f.dockId, f.name, f.needs))}
            </ul>
          )}
        </Panel>
        <Panel>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
            <div className="grow">
              <p className="text-label-lg">Setup</p>
              <p className="text-on-surface-variant">
                {setupNow.paidPaise > 0
                  ? `${rupees(setupNow.paidPaise)} is paid. It is never charged again.`
                  : `Once, with the first payment. ${setupList ? `Starts at ${rupees(setupList.pricePaise)}. ` : ''}0 for none.`}
              </p>
            </div>
            <Field
              label="Setup, once"
              className="w-32"
              prefix="₹"
              inputMode="decimal"
              readOnly={!mayPrice}
              value={setupPrice}
              onChange={(e) => setSetupPrice(e.target.value)}
            />
            {wantedSetup.error !== undefined && setupPrice.trim() !== '' && (
              <p role="alert" className="text-label sm:w-32 sm:shrink-0">
                {wantedSetup.error}
              </p>
            )}
          </div>
        </Panel>
        {props.more}
      </div>
      <Panel title="What the owner sees">
        <p className="wrap-anywhere">{restaurant} Bundle</p>
        <p className="mb-3 text-caption text-on-surface-variant">
          The features and the total, never the single prices.
        </p>
        {total}
        {missing.length > 0 && (
          <p role="status" className="mt-3">
            Price missing: {missing.join(', ')}
          </p>
        )}
        <Button className="mt-4" block disabled={!canSave || props.ready === false} onClick={ask}>
          {action}
        </Button>
      </Panel>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title={onlyRemoval ? `Remove ${names}` : action}
        actions={
          <>
            <Button look="secondary" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              busy={busy}
              disabled={later ? !dayFits : mustLook && openSeen === undefined}
              onClick={() =>
                void (
                  later
                    ? onRemove(removed, lastDay)
                    : onSave(checked.lines, openSeen ?? {}, wantedSetup.pricePaise ?? 0)
                ).then((ok) => {
                  if (ok) return setAsking(false);
                  // Something may have opened since: look again before the next try.
                  setOpenSeen(undefined);
                  setLooks((n) => n + 1);
                })
              }
            >
              {onlyRemoval ? 'Remove' : action}
            </Button>
          </>
        }
      >
        {!onlyRemoval && (
          <p>
            {removed.length > 0
              ? 'Removed features become read-only at once, also what is unfinished. To choose a day for them, save the other changes first.'
              : 'This applies at once.'}
          </p>
        )}
        {asking && mustLook && (
          <OpenWork
            key={looks}
            restaurantId={props.restaurantId ?? ''}
            docks={removed}
            onRead={setOpenSeen}
          />
        )}
        {onlyRemoval && (
          <fieldset className="flex flex-col gap-3">
            <legend className="sr-only">When</legend>
            <When
              label="On a day"
              hint="Works until then. What is open can be finished."
              checked={when === 'day'}
              onChoose={() => setWhen('day')}
            />
            {when === 'day' && (
              <Field
                label="Last day"
                type="date"
                className="pl-9"
                min={today()}
                max={daysAfter(today(), REMOVAL_DAYS_MAX)}
                value={lastDay}
                onChange={(e) => setLastDay(e.target.value)}
              />
            )}
            <When
              label="Now"
              hint="Read-only at once, also what is unfinished."
              checked={when === 'now'}
              onChoose={() => setWhen('now')}
            />
          </fieldset>
        )}
        {total}
      </Dialog>
    </div>
  );
}

function When(props: { label: string; hint: string; checked: boolean; onChoose: () => void }) {
  return (
    <label className="flex min-h-touch cursor-pointer items-start gap-4 py-1">
      <input
        type="radio"
        name="when"
        className="mt-0.5 size-5 shrink-0 accent-primary"
        checked={props.checked}
        onChange={props.onChoose}
      />
      <span>
        <span className="block text-label-lg">{props.label}</span>
        <span className="block text-on-surface-variant">{props.hint}</span>
      </span>
    </label>
  );
}

/** What is unfinished in the features being removed. Without it they cannot be removed. */
function OpenWork(props: {
  restaurantId: string;
  docks: string[];
  onRead: (seen: Record<string, number>) => void;
}) {
  const { restaurantId, docks, onRead } = props;
  const query = docks.map((d) => `dock=${encodeURIComponent(d)}`).join('&');
  const page = useLoad<{ docks: { dockId: string; open: number | null }[] }>(
    `restaurants/${restaurantId}/open-work?${query}`,
  );
  const found = page.data?.docks;
  const unread = found?.some((f) => f.open === null) ?? false;
  useEffect(() => {
    if (found && !unread) onRead(Object.fromEntries(found.map((f) => [f.dockId, f.open ?? 0])));
  }, [found, unread, onRead]);

  if (page.error !== undefined || unread) {
    return (
      <div role="alert">
        <p>
          {page.error !== undefined
            ? wordsFor(page.error)
            : 'The unfinished work could not be read, so nothing can be removed now.'}
        </p>
        <Button look="secondary" onClick={page.reload}>
          Try again
        </Button>
      </div>
    );
  }
  if (!found) return <p>Looking for unfinished work…</p>;
  return (
    <ul aria-label="Unfinished work">
      {found.map((f) => (
        <li key={f.dockId}>
          {featureName(f.dockId)}:{' '}
          {f.open ? `${count(f.open, 'thing')} still unfinished` : 'nothing unfinished'}
        </li>
      ))}
    </ul>
  );
}
