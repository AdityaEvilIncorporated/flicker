import {
  callServer,
  leaveTo,
  useDeviceRecords,
  useOnline,
  useServer,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Button, Empty, Field, PageHeader, Select, useToast } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { bottlesText, mlText } from '../rules';
import {
  Foot,
  Group,
  Hint,
  Line,
  LIST,
  NeedsInternet,
  OfflineNote,
  PAGE,
  post,
  Problem,
  problemText,
  SECOND,
  useRecordId,
  useSaveHere,
  useUnsent,
  useWork,
  Waiting,
  Why,
} from './common';
import {
  bottleHref,
  BOTTLES_HREF,
  BOTTLES_PATH,
  COUNT_KIND,
  readWhole,
  unsentCount,
  whenText,
  type Bottle,
} from './model';

/** What should be left in the bottles, against what somebody counts. Only for managers. */
export default function BottlesScreen({ canChange, rest }: ScreenProps) {
  const loaded = useServer<{ bottles: readonly Bottle[] }>(BOTTLES_PATH, {
    ...{ live: true, liveEveryMs: 5_000, keep: true },
  });
  const { reload, data } = loaded;
  const unsent = unsentCount(useDeviceRecords());
  useUnsent(() => reload());
  const [page = '', id = ''] = rest.split('/');
  if (page === 'b' && id !== '') return <BottlePage key={id} id={id} canChange={canChange} />;
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Bottles" {...(page === '' ? {} : { back: BOTTLES_HREF })} />
        <Waiting error={loaded.error} reload={() => reload()} />
      </div>
    );
  }
  const { bottles } = data;
  const props = { bottles, only: id, reload: () => reload() };
  if (canChange) {
    if (page === 'count') return <CountPage key={id} unsent={unsent} {...props} />;
    if (page === 'received') return <ReceivedPage {...props} />;
    if (page === 'spilled') return <SpilledPage {...props} />;
  }
  return (
    <div className={PAGE}>
      <PageHeader title="Bottles" />
      <OfflineNote since={loaded.loadedAt}>You can still count.</OfflineNote>
      {unsent > 0 && <Hint>What you saved here sends when the internet is back.</Hint>}
      {bottles.length === 0 ? (
        <Empty title="No bottles to count yet">
          Add drinks first, and say how much one bottle holds.
        </Empty>
      ) : (
        <>
          {canChange && (
            <div className="flex flex-wrap gap-2">
              <a href={`${BOTTLES_HREF}/count`} className={SECOND}>
                Count
              </a>
              <a href={`${BOTTLES_HREF}/received`} className={SECOND}>
                Bottles came in
              </a>
              <a href={`${BOTTLES_HREF}/spilled`} className={SECOND}>
                Spilled or broken
              </a>
            </div>
          )}
          <Hint>This is what should be there now.</Hint>
          <ul aria-label="Bottles" className={LIST}>
            {bottles.map((one) => (
              <Line
                key={one.id}
                href={bottleHref(one.id)}
                name={one.name}
                under={
                  one.ml < 0
                    ? 'Less than nothing. Count it'
                    : one.lastCount === null
                      ? 'Never counted'
                      : `Counted ${whenText(one.lastCount.at)}, ${differenceText(one, one.lastCount.differenceMl)}`
                }
                end={<span className="text-label-lg">{bottlesText(one, one.bottleMl)}</span>}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** "150 ml missing, 5 pegs" */
function differenceText({ peg }: Pick<Bottle, 'peg'>, differenceMl: number): string {
  if (differenceMl === 0) return 'nothing missing';
  const size = Math.abs(differenceMl);
  const word = differenceMl < 0 ? 'missing' : 'more than expected';
  const pegs = peg ? Math.floor(size / peg.ml) : 0;
  const about =
    peg && pegs > 0 ? `, ${size % peg.ml === 0 ? '' : 'about '}${pegs}× ${peg.name}` : '';
  return `${mlText(size)} ${word}${about}`;
}

interface Move {
  readonly id: string;
  readonly kind: 'received' | 'spilled' | 'counted';
  readonly ml: number;
  readonly countedMl: number | null;
  readonly countedClosed: number | null;
  readonly reason: string | null;
  readonly by: string | null;
  readonly at: string;
}
interface Story {
  readonly bottle: Bottle;
  readonly moves: readonly Move[];
  readonly total: number;
  readonly next: string | null;
}

function BottlePage({ id, canChange }: { id: string; canChange: boolean }) {
  const { data, error, reload } = useServer<Story>(`${BOTTLES_PATH}/${id}`, {
    ...{ live: true, liveEveryMs: 5_000 },
  });
  const [older, setOlder] = useState<readonly Move[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const { run, busy } = useWork();
  useEffect(() => {
    setOlder([]);
    setNext(data?.next ?? null);
  }, [data]);
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Bottle" back={BOTTLES_HREF} />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  const { bottle } = data;
  const { since, lastCount, bottleMl, peg } = bottle;
  const more = () =>
    run(async () => {
      const page = await callServer<Story>(`${BOTTLES_PATH}/${id}?after=${next}`);
      setOlder([...older, ...page.moves]);
      setNext(page.next);
    });
  const sold = peg ? `${Math.round(since.soldMl / peg.ml)}× ${peg.name}` : undefined;
  return (
    <div className={PAGE}>
      <PageHeader title={bottle.name} back={BOTTLES_HREF} />
      <section aria-label="Should be there" className="panel px-4 py-3">
        <p className="figure text-headline">{bottlesText(bottle, bottleMl)}</p>
        <Hint>
          should be there now.{' '}
          {lastCount === null
            ? 'It was never counted.'
            : `Last counted ${whenText(lastCount.at)}: ${differenceText(bottle, lastCount.differenceMl)}.`}
        </Hint>
      </section>
      {canChange && !bottle.isArchived && (
        <div className="flex flex-wrap gap-2">
          <a href={`${BOTTLES_HREF}/count/${id}`} className={SECOND}>
            Count
          </a>
          <a href={`${BOTTLES_HREF}/received/${id}`} className={SECOND}>
            Bottles came in
          </a>
          <a href={`${BOTTLES_HREF}/spilled/${id}`} className={SECOND}>
            Spilled or broken
          </a>
        </div>
      )}
      <Group title={lastCount === null ? 'Until now' : 'Since that count'}>
        <Line
          name="Came in"
          end={
            <span className="text-label-lg">
              {bottlesText(
                { ml: since.receivedMl, closedBottles: Math.round(since.receivedMl / bottleMl) },
                bottleMl,
              )}
            </span>
          }
        />
        <Line
          name="Opened"
          end={
            <span className="text-label-lg">
              {since.openedBottles === 1 ? '1 bottle' : `${since.openedBottles} bottles`}
            </span>
          }
        />
        <Line
          name="Sold"
          {...(sold && since.soldMl > 0 ? { under: `As much as ${sold}` } : {})}
          end={<span className="text-label-lg">{mlText(since.soldMl)}</span>}
        />
        <Line
          name="Spilled or broken"
          end={<span className="text-label-lg">{mlText(since.spilledMl)}</span>}
        />
      </Group>
      <Group title="History" count={data.total}>
        {[...data.moves, ...older].map((one) => (
          <Line
            key={one.id}
            name={
              one.kind === 'received'
                ? 'Came in'
                : one.kind === 'spilled'
                  ? 'Spilled or broken'
                  : `Counted ${bottlesText({ ml: one.countedMl ?? 0, closedBottles: one.countedClosed ?? 0 }, bottleMl)}`
            }
            under={[whenText(one.at) + (one.by === null ? '' : `, by ${one.by}`), one.reason]
              .filter((text) => text !== null)
              .join('. ')}
            end={
              <span className="text-label-lg">
                {one.ml > 0 ? '+' : ''}
                {mlText(one.ml)}
              </span>
            }
          />
        ))}
      </Group>
      {next !== null && (
        <Button look="secondary" busy={busy} onClick={() => void more()}>
          Show older
        </Button>
      )}
    </div>
  );
}

interface FormProps {
  readonly bottles: readonly Bottle[];
  /** One drink, when it is opened from its own page. */
  readonly only: string;
  readonly reload: () => void;
}
const backOf = (only: string) => (only === '' ? BOTTLES_HREF : bottleHref(only));

/** A half-done count survives a locked screen, for the person who typed it only. */
const kept = new Map<string, Readonly<Record<string, string>>>();

function CountPage({ bottles, only, unsent, reload }: FormProps & { unsent: number }) {
  const { person } = useSignedIn();
  const draft = `${person.key} ${only}`;
  const [typed, setTyped] = useState(() => kept.get(draft) ?? {});
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const saveHere = useSaveHere(unsent);
  const toast = useToast();
  const { run, busy } = useWork();
  const shown = only === '' ? bottles : bottles.filter((one) => one.id === only);
  const type = (key: string, text: string) => {
    const next = { ...typed, [key]: text };
    kept.set(draft, next);
    setTyped(next);
  };
  const rows = shown.map((bottle) => {
    const [closedText, openText] = [
      typed[`${bottle.id} closed`]?.trim() ?? '',
      typed[`${bottle.id} open`]?.trim() ?? '',
    ];
    const isTyped = closedText !== '' || openText !== '';
    const closedBottles = closedText === '' ? 0 : readWhole(closedText, 10_000);
    const open = openText === '' ? 0 : readWhole(openText, 1_000_000);
    const isWrong = closedBottles === undefined || open === undefined;
    return { bottle, isTyped, isWrong, closedBottles: closedBottles ?? 0, openMl: open ?? 0 };
  });
  const counted = rows.filter((one) => one.isTyped);
  const wrong = counted.filter((one) => one.isWrong).length;
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = {
          counts: counted.map(({ bottle, closedBottles, openMl }) => ({
            ...{ drinkId: bottle.id, closedBottles, openMl },
          })),
        };
        const how = await saveHere(COUNT_KIND, '/counts', body, recordId(body));
        kept.delete(draft);
        reload();
        toast(how === 'sent' ? 'Count saved' : 'Count saved on this device');
        leaveTo(backOf(only));
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <div className={PAGE}>
      <PageHeader title="Count bottles" back={backOf(only)} />
      <Hint>
        Type the closed bottles, and what is left in the open ones together. What you leave empty
        stays as it is.
      </Hint>
      <ul aria-label="Bottles" className={LIST}>
        {rows.map(({ bottle, isTyped, isWrong, closedBottles, openMl }) => {
          const now = closedBottles * bottle.bottleMl + openMl;
          return (
            <li key={bottle.id} className="flex flex-col gap-2 px-4 py-3">
              <p>
                <span className="block text-label-lg break-words">{bottle.name}</span>
                <span
                  id={`count-${bottle.id}`}
                  className="block text-caption text-on-surface-variant"
                >
                  {isWrong
                    ? 'Type whole numbers'
                    : isTyped
                      ? `Expected ${bottlesText(bottle, bottle.bottleMl)}: ${differenceText(bottle, now - bottle.ml)}`
                      : `A bottle holds ${mlText(bottle.bottleMl)}`}
                </span>
              </p>
              <div className="grid grid-cols-2 gap-2">
                {(['closed', 'open'] as const).map((part) => (
                  <label key={part} className="flex items-center gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={7}
                      aria-label={`${bottle.name}, ${part === 'closed' ? 'closed bottles' : 'ml in open bottles'}`}
                      aria-describedby={`count-${bottle.id}`}
                      aria-invalid={isWrong || undefined}
                      value={typed[`${bottle.id} ${part}`] ?? ''}
                      onChange={(e) => type(`${bottle.id} ${part}`, e.target.value)}
                      className={`h-touch w-20 min-w-0 rounded border bg-surface-bright px-3 text-right text-body-lg ${
                        isWrong ? 'border-error' : 'border-outline'
                      }`}
                    />
                    <span aria-hidden className="text-on-surface-variant">
                      {part === 'closed' ? 'closed' : 'ml open'}
                    </span>
                  </label>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      <Problem text={problem} />
      <Foot>
        <Button
          block
          busy={busy}
          disabled={counted.length === 0 || wrong > 0}
          onClick={() => void save()}
        >
          {only !== '' || counted.length === 0
            ? 'Save count'
            : `Save count, ${counted.length} of ${rows.length}`}
        </Button>
      </Foot>
    </div>
  );
}

const ChooseDrink = ({
  bottles,
  value,
  onChange,
}: {
  bottles: readonly Bottle[];
  value: string;
  onChange: (id: string) => void;
}) => (
  <Select
    label="Drink"
    value={value}
    options={[
      { value: '', label: 'Choose a drink' },
      ...bottles.map((one) => ({ value: one.id, label: one.name })),
    ]}
    onChange={onChange}
  />
);

function useSend(only: string, reload: () => void) {
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const toast = useToast();
  const { run, busy } = useWork();
  const send = (body: object, done: string) =>
    run(
      async () => {
        setProblem(undefined);
        await post('/bottles', recordId(body), body);
        reload();
        toast(done);
        leaveTo(backOf(only));
      },
      (error) => setProblem(problemText(error)),
    );
  return { send, busy, problem };
}

function ReceivedPage({ bottles, only, reload }: FormProps) {
  const [drinkId, setDrinkId] = useState(only);
  const [text, setText] = useState('');
  const online = useOnline();
  const { send, busy, problem } = useSend(only, reload);
  const count = readWhole(text, 10_000);
  return (
    <div className={PAGE}>
      <PageHeader title="Bottles came in" back={backOf(only)} />
      <ChooseDrink bottles={bottles} value={drinkId} onChange={setDrinkId} />
      <Field
        label="How many bottles"
        hint="A wrong number is put right with the next count."
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        value={text}
        onChange={(e) => setText(e.target.value)}
        {...(text.trim() !== '' && !count ? { error: 'Type a whole number, such as 12' } : {})}
      />
      <Problem text={problem} />
      <NeedsInternet />
      <Foot>
        <Button
          block
          busy={busy}
          disabled={drinkId === '' || !count || !online}
          onClick={() => void send({ kind: 'received', drinkId, bottles: count }, 'Bottles added')}
        >
          Add bottles
        </Button>
      </Foot>
    </div>
  );
}

function SpilledPage({ bottles, only, reload }: FormProps) {
  const [drinkId, setDrinkId] = useState(only);
  const [text, setText] = useState('');
  const [reason, setReason] = useState<string>();
  const online = useOnline();
  const { send, busy, problem } = useSend(only, reload);
  const ml = readWhole(text, 1_000_000);
  const bottle = bottles.find((one) => one.id === drinkId);
  return (
    <div className={PAGE}>
      <PageHeader title="Spilled or broken" back={backOf(only)} />
      <ChooseDrink bottles={bottles} value={drinkId} onChange={setDrinkId} />
      <div className="flex flex-col gap-2">
        <Field
          label="How much, in ml"
          inputMode="numeric"
          autoComplete="off"
          maxLength={7}
          value={text}
          onChange={(e) => setText(e.target.value)}
          {...(text.trim() !== '' && !ml ? { error: 'Type a whole number, such as 30' } : {})}
        />
        {bottle && (
          <Button look="quiet" onClick={() => setText(String(bottle.bottleMl))}>
            A whole bottle, {mlText(bottle.bottleMl)}
          </Button>
        )}
      </div>
      <Why usual={['Spilled', 'Broken', 'Sent back', 'Free drink']} onChange={setReason} />
      <Problem text={problem} />
      <NeedsInternet />
      <Foot>
        <Button
          block
          busy={busy}
          disabled={drinkId === '' || !ml || !reason || !online}
          onClick={() => void send({ kind: 'spilled', drinkId, ml, reason }, 'Saved')}
        >
          Save
        </Button>
      </Foot>
    </div>
  );
}
