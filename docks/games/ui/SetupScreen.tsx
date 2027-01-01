import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import {
  dayInWords,
  Hint,
  NeedsInternet,
  Problem,
  readRupees,
  rupees,
  useWork,
  Waiting,
  wholeNumber,
} from '@flicker/dock-sdk/counter';
import { Button, Field, PageHeader, Select, Toggle, useToast } from '@flicker/ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { costOfDraws, DRAWS } from '../rules';
import { Limit } from './Limit';
import {
  KIND_LIST,
  KIND_NAMES,
  PATH,
  ROW,
  ROWS,
  SETUP,
  type Every,
  type Kind,
  type ShownGame,
} from './model';
import { REASONS } from './reasons';
import { periodsText } from './words';

const ABOUT: Readonly<Record<Kind, string>> = {
  scratch: 'A card for each paid bill. Some of them win.',
  streak: 'A prize for coming so many weeks in a row.',
  referral: 'A prize for a guest and the friend they bring.',
};
const STATES: Readonly<Record<ShownGame['state'], string>> = {
  on: 'On',
  off: 'Off',
  ended: 'Ended',
  used_up: 'Budget used',
};

/** The three games, or one of them: what follows `setup/` says which. */
export default function SetupScreen({ canChange, rest }: ScreenProps) {
  const { data, error, reload } = useServer<{ games: ShownGame[] }>(`${PATH}/games`, {
    live: true,
  });
  const kind = KIND_LIST.find((k) => k === rest.split('/')[0]);
  const game = (k: Kind) => data?.games.find((g) => g.kind === k);
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <NeedsInternet>No internet. Changing a game needs a connection.</NeedsInternet>
      {!data ? (
        <Waiting error={error} reload={reload} what="the games" />
      ) : kind !== undefined ? (
        <GameForm key={kind} kind={kind} game={game(kind)} canChange={canChange} />
      ) : (
        <ul aria-label="Games" className={ROWS}>
          {KIND_LIST.map((k) => (
            <li key={k}>
              <a href={`${SETUP}/${k}`} className={`${ROW} justify-between py-3`}>
                <span className="flex min-w-0 flex-col">
                  <span className="text-label-lg">{KIND_NAMES[k]}</span>
                  <span className="text-on-surface-variant">{ABOUT[k]}</span>
                </span>
                <span className="shrink-0 text-on-surface-variant">
                  {STATES[game(k)?.state ?? 'off']}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** How a game goes, above its settings. */
function Results({ game }: { game: ShownGame }) {
  const { kind, played, budgetPaise, givenPaise, openPaise } = game;
  const rows: [string, string][] = [
    ...(kind === 'scratch' ? [['Cards given', String(played)] as [string, string]] : []),
    ...(kind === 'referral' ? [['Friends brought', String(played)] as [string, string]] : []),
    ['Prizes handed over', `${game.givenCount}, ${rupees(givenPaise)}`],
    ['Won, not collected yet', `${game.openCount}, ${rupees(openPaise)}`],
    ['Left of the budget', rupees(Math.max(0, budgetPaise - givenPaise - openPaise))],
  ];
  return (
    <section aria-label="Results" className="panel p-4">
      <dl className="flex flex-col gap-1">
        {rows.map(([name, value]) => (
          <div key={name} className="flex justify-between gap-3">
            <dt className="text-on-surface-variant">{name}</dt>
            <dd className="text-right">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

interface PrizeForm {
  readonly id: string;
  readonly name: string;
  readonly cost: string;
  readonly chance: string;
  readonly hasMost: boolean;
  readonly most: string;
}
const amountText = (paise: number | null | undefined) =>
  paise === null || paise === undefined ? '' : String(paise / 100);
const newPrize = (chance = ''): PrizeForm => ({
  ...{ id: crypto.randomUUID(), name: '', cost: '', chance, hasMost: false, most: '' },
});
const EVERY: readonly { value: Every; label: string }[] = [
  { value: 'day', label: 'Every day' },
  { value: 'week', label: 'Every week' },
  { value: 'month', label: 'Every month' },
];
const MOST_PRIZES = 8;
const MAX_PRIZE_PAISE = 1_000_000;

const costOf = (p: PrizeForm) => {
  const paise = readRupees(p.cost);
  return paise !== undefined && paise >= 1 && paise <= MAX_PRIZE_PAISE ? paise : undefined;
};

function GameForm({
  kind,
  game,
  canChange,
}: {
  kind: Kind;
  game: ShownGame | undefined;
  canChange: boolean;
}) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [problem, setProblem] = useState<string>();
  const [id, setId] = useState(() => crypto.randomUUID());
  const [gameId, setGameId] = useState(() => game?.gameId ?? crypto.randomUUID());
  const [form, setForm] = useState(() => ({
    // Whoever opens it for the first time wants it on.
    active: game?.active ?? true,
    prizes:
      game?.prizes.map((p): PrizeForm => ({
        ...{ id: p.id, name: p.name, cost: amountText(p.costPaise), chance: String(p.chance) },
        ...{ hasMost: p.most !== null, most: p.most === null ? '' : String(p.most) },
      })) ?? (kind === 'referral' ? [newPrize(), newPrize()] : [newPrize()]),
    budget: amountText(game?.budgetPaise),
    hasSpend: (game?.minSpendPaise ?? null) !== null,
    spend: amountText(game?.minSpendPaise),
    hasEnd: (game?.lastDay ?? null) !== null,
    lastDay: game?.lastDay ?? '',
    prizeDays: String(game?.prizeDays ?? 30),
    every: game?.every ?? ('week' as Every),
    times: String(game?.times ?? 4),
    friends: String(game?.mostFriends ?? 10),
  }));
  const set = (changes: Partial<typeof form>) => {
    setForm({ ...form, ...changes });
    setId(crypto.randomUUID());
  };
  const setPrize = (i: number, changes: Partial<PrizeForm>) =>
    set({ prizes: form.prizes.map((p, n) => (n === i ? { ...p, ...changes } : p)) });

  const prizes = form.prizes.map((p) => ({
    ...{ id: p.id, name: p.name.trim(), costPaise: costOf(p) },
    chance: kind === 'scratch' ? wholeNumber(p.chance, 1, DRAWS) : DRAWS,
    most: p.hasMost ? wholeNumber(p.most, 1, 1_000_000) : null,
  }));
  const winning = prizes.reduce((sum, p) => sum + (p.chance ?? 0), 0);
  const budgetPaise = readRupees(form.budget);
  const minSpendPaise = form.hasSpend ? readRupees(form.spend) || undefined : null;
  const lastDay = form.hasEnd ? form.lastDay || undefined : null;
  const prizeDays = wholeNumber(form.prizeDays, 1, 365);
  const times = wholeNumber(form.times, 2, 60);
  const mostFriends = wholeNumber(form.friends, 1, 1000);
  const dearest = Math.max(0, ...prizes.map((p) => p.costPaise ?? 0));
  const together = prizes.reduce((sum, p) => sum + (p.costPaise ?? 0), 0);
  const least = kind === 'referral' ? together : dearest;
  const budgetOk = !!budgetPaise && budgetPaise <= 1_000_000_000 && budgetPaise >= least;
  const ok =
    prizes.every(
      (p) =>
        p.name !== '' &&
        p.costPaise !== undefined &&
        p.chance !== undefined &&
        p.most !== undefined,
    ) &&
    (kind !== 'scratch' || winning <= DRAWS) &&
    budgetOk &&
    minSpendPaise !== undefined &&
    lastDay !== undefined &&
    prizeDays !== undefined &&
    (kind !== 'streak' || times !== undefined) &&
    (kind !== 'referral' || mostFriends !== undefined);
  const off = !canChange || !online || busy;
  const isNew = gameId !== game?.gameId;

  const save = () =>
    void run(async () => {
      setProblem(undefined);
      const [first, second] = prizes.map(({ id: prizeId, name, costPaise }) => ({
        ...{ id: prizeId, name, costPaise },
      }));
      await callServer(`${PATH}/games`, {
        method: 'POST',
        body: {
          ...{ id, gameId, kind, active: form.active, budgetPaise, minSpendPaise },
          ...{ lastDay, prizeDays },
          ...(kind === 'scratch' ? { prizes } : {}),
          ...(kind === 'streak' ? { prize: first, every: form.every, times } : {}),
          ...(kind === 'referral' ? { guestPrize: first, friendPrize: second, mostFriends } : {}),
        },
      });
      toast('Saved');
      window.location.hash = SETUP;
    }, setProblem);

  const whole = (bad: boolean, words = 'Check the number') => (bad ? words : undefined);
  return (
    <>
      <PageHeader back={SETUP} title={KIND_NAMES[kind]} />
      {game && !isNew && <Results game={game} />}
      {game && !isNew && (game.state === 'ended' || game.state === 'used_up') && (
        <section className="flex flex-col gap-2">
          <p>
            {game.state === 'ended'
              ? `It ended on ${dayInWords(game.lastDay ?? '')}.`
              : 'What is left of the budget is too little for a prize. Raise it, or start again.'}
          </p>
          {canChange && (
            <Button
              look="secondary"
              disabled={off}
              onClick={() => {
                setGameId(crypto.randomUUID());
                set({ active: true, hasEnd: false, lastDay: '' });
              }}
            >
              Start again with a whole budget
            </Button>
          )}
        </section>
      )}
      {game && isNew && <p role="status">This begins the game again. Prizes won before stay.</p>}
      <div className="panel px-4">
        <Toggle
          label="Switched on"
          checked={form.active}
          disabled={off}
          onChange={(active) => set({ active })}
        />
      </div>
      {kind === 'streak' && (
        <section aria-label="Streak" className="panel flex flex-col gap-3 p-4">
          <Select
            label="The guest comes"
            value={form.every}
            options={EVERY}
            disabled={off}
            onChange={(every) => set({ every })}
          />
          <Field
            label="Times in a row"
            inputMode="numeric"
            autoComplete="off"
            maxLength={2}
            value={form.times}
            disabled={off}
            error={whole(times === undefined, 'From 2 to 60')}
            onChange={(e) => set({ times: e.target.value })}
          />
          {times !== undefined && (
            <Hint>
              A prize after {periodsText(times, form.every)} with at least one visit in each. Then
              it begins again.
            </Hint>
          )}
        </section>
      )}
      {form.prizes.map((prize, i) => {
        const title =
          kind === 'referral'
            ? i === 0
              ? 'For who brings a friend'
              : 'For the friend'
            : form.prizes.length === 1
              ? 'Prize'
              : `Prize ${i + 1}`;
        return (
          <fieldset key={prize.id} className="panel flex min-w-0 flex-col gap-3 p-4">
            <legend className="sr-only">{title}</legend>
            <div className="flex min-h-8 items-center justify-between">
              <span aria-hidden className="text-title">
                {title}
              </span>
              {form.prizes.length > 1 && kind === 'scratch' && canChange && (
                <Button
                  look="quiet"
                  aria-label={`Remove ${title}`}
                  disabled={off}
                  onClick={() => set({ prizes: form.prizes.filter((p) => p.id !== prize.id) })}
                >
                  Remove
                </Button>
              )}
            </div>
            <Field
              label="What the guest gets"
              placeholder="A free masala chai"
              autoComplete="off"
              maxLength={60}
              value={prize.name}
              disabled={off}
              onChange={(e) => setPrize(i, { name: e.target.value })}
            />
            <div className={kind === 'scratch' ? 'grid grid-cols-2 items-start gap-3' : ''}>
              <Field
                label="It costs you"
                prefix="₹"
                inputMode="decimal"
                autoComplete="off"
                maxLength={8}
                value={prize.cost}
                disabled={off}
                error={
                  prize.cost !== '' && costOf(prize) === undefined
                    ? 'From ₹1 to ₹10,000'
                    : undefined
                }
                onChange={(e) => setPrize(i, { cost: e.target.value })}
              />
              {kind === 'scratch' && (
                <Field
                  label="Wins, of 1,000 cards"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={4}
                  value={prize.chance}
                  disabled={off}
                  error={whole(
                    prize.chance !== '' && prizes[i]?.chance === undefined,
                    'From 1 to 1,000',
                  )}
                  onChange={(e) => setPrize(i, { chance: e.target.value })}
                />
              )}
            </div>
            {kind === 'scratch' && (
              <div className="-mx-4 -mb-2">
                <Limit
                  label="Only so many"
                  on={prize.hasMost}
                  disabled={off}
                  onChange={(hasMost) => setPrize(i, { hasMost })}
                >
                  <Field
                    label="Most of this prize"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={7}
                    value={prize.most}
                    disabled={off}
                    error={whole(prizes[i]?.most === undefined)}
                    onChange={(e) => setPrize(i, { most: e.target.value })}
                  />
                </Limit>
              </div>
            )}
          </fieldset>
        );
      })}
      {kind === 'scratch' && (
        <>
          {form.prizes.length < MOST_PRIZES && canChange && (
            <Button
              look="secondary"
              icon={<Plus aria-hidden className="size-5" />}
              disabled={off}
              onClick={() => set({ prizes: [...form.prizes, newPrize()] })}
            >
              Add a prize
            </Button>
          )}
          {winning > DRAWS ? (
            <Problem text="These are more than 1,000 cards together." />
          ) : (
            winning > 0 && (
              <p>
                {winning.toLocaleString('en-IN')} of 1,000 cards win. A card costs you about{' '}
                {rupees(
                  Math.round(
                    costOfDraws(
                      prizes.map((p) => ({ chance: p.chance ?? 0, costPaise: p.costPaise ?? 0 })),
                    ) / DRAWS,
                  ),
                )}
                .
              </p>
            )
          )}
        </>
      )}
      <section aria-label="Limits" className="panel divide-y divide-outline-variant">
        <div className="flex flex-col gap-3 p-4">
          <Field
            label="Budget for prizes"
            prefix="₹"
            inputMode="decimal"
            autoComplete="off"
            maxLength={10}
            value={form.budget}
            disabled={off}
            hint="When it is used, nobody wins anything more."
            error={
              form.budget !== '' && !budgetOk
                ? budgetPaise && budgetPaise < least
                  ? `One win costs up to ${rupees(least)}`
                  : 'Check the amount'
                : undefined
            }
            onChange={(e) => set({ budget: e.target.value })}
          />
          <Field
            label="Days to collect a prize"
            inputMode="numeric"
            autoComplete="off"
            maxLength={3}
            value={form.prizeDays}
            disabled={off}
            error={whole(prizeDays === undefined, 'From 1 to 365')}
            onChange={(e) => set({ prizeDays: e.target.value })}
          />
          {kind === 'referral' && (
            <Field
              label="Most friends for one guest"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              value={form.friends}
              disabled={off}
              error={whole(mostFriends === undefined, 'From 1 to 1,000')}
              onChange={(e) => set({ friends: e.target.value })}
            />
          )}
        </div>
        <Limit
          label="Only from a smallest bill"
          on={form.hasSpend}
          disabled={off}
          onChange={(hasSpend) => set({ hasSpend })}
        >
          <Field
            label="Smallest bill"
            prefix="₹"
            inputMode="decimal"
            autoComplete="off"
            maxLength={9}
            value={form.spend}
            disabled={off}
            error={minSpendPaise === undefined ? 'Check the amount' : undefined}
            onChange={(e) => set({ spend: e.target.value })}
          />
        </Limit>
        <Limit
          label="Only until a day"
          on={form.hasEnd}
          disabled={off}
          onChange={(hasEnd) => set({ hasEnd })}
        >
          <Field
            label="Last day"
            type="date"
            value={form.lastDay}
            disabled={off}
            onChange={(e) => set({ lastDay: e.target.value })}
          />
        </Limit>
      </section>
      <Problem text={problem} />
      {canChange && (
        <Button busy={busy} disabled={off || !ok} onClick={save}>
          Save game
        </Button>
      )}
    </>
  );
}
