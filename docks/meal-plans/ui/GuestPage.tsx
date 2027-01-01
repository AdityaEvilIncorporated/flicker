import { callServer, useOnline, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import {
  copyText,
  dayInWords,
  dinerAddress,
  Hint,
  ManagerYes,
  NeedsInternet,
  Problem,
  readRupees,
  refusalOf,
  rupees,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import {
  Button,
  Field,
  Loading,
  PageHeader,
  QrDisplay,
  Select,
  Sheet,
  useToast,
} from '@flicker/ui';
import { useEffect, useRef, useState } from 'react';
import {
  choosePass,
  TIMES,
  timeNow,
  worthLeft,
  type BackReason,
  type EndReason,
  type Paid,
  type Time,
} from '../rules';
import {
  BACK_NAMES,
  END_NAMES,
  GUESTS,
  isOpen,
  momentText,
  nameOf,
  options,
  PAID_NAMES,
  PATH,
  REASONS,
  type GuestView,
  type Pass,
} from './model';
import { LINE, LIST, Pick, Words } from './parts';
import { mealsText, timesText, untilText } from './words';

const CORRECT = 'meals.correct';
interface Loaded {
  readonly guest: GuestView;
  readonly today: string;
  readonly hadToday: readonly Time[];
}
type Open =
  | { what: 'again'; time: Time; id: string }
  | { what: 'end'; pass: Pass }
  | { what: 'back'; id: string; words: string }
  | { what: 'code' | 'meals' };

/** One guest: what they have left, a meal now, and what was before. */
export function GuestPage({
  guestId,
  canSell,
  canServe,
}: {
  guestId: string;
  canSell: boolean;
  canServe: boolean;
}) {
  const { data, error, reload } = useServer<Loaded>(`${PATH}/guests/${guestId}`, { live: true });
  const { run, busy } = useWork(REASONS);
  const online = useOnline();
  const toast = useToast();
  const [open, setOpen] = useState<Open>();
  const [problem, setProblem] = useState<string>();
  /** The id of a meal that got no answer, so that trying again is the same meal. */
  const pending = useRef<Partial<Record<Time, string>>>({});
  const close = () => setOpen(undefined);
  const done = (words: string) => {
    close();
    toast(words);
    reload();
  };
  if (!data) {
    return (
      <>
        <PageHeader back={GUESTS} title="Meal plan" />
        <Waiting error={error} reload={reload} what="the guest" />
      </>
    );
  }
  const { guest, hadToday } = data;
  const current = guest.passes.filter(isOpen);
  const before = guest.passes.filter((one) => !isOpen(one));
  const serves = canServe && !guest.deleted;
  const may = serves && online && !busy;
  const times = TIMES.filter(
    (time) => typeof choosePass(guest.passes, time, data.today) !== 'string',
  );
  const now = timeNow(new Date());
  const first = times.includes(now) ? now : undefined;
  const use = (time: Time) => {
    const id = (pending.current[time] ??= crypto.randomUUID());
    setProblem(undefined);
    void run(
      async () => {
        await callServer(`${PATH}/meals`, { method: 'POST', body: { id, guestId, time } });
        pending.current = {};
        done(`${timesText([time])} used`);
      },
      (words, failure) => {
        if (refusalOf(failure)?.reason === 'had_already') setOpen({ what: 'again', time, id });
        else setProblem(words);
        reload({ background: true });
      },
    );
  };
  const step = (pass: Pass, what: 'pause' | 'resume') => {
    setProblem(undefined);
    void run(async () => {
      await callServer(`${PATH}/passes/${pass.id}/${what}`, {
        ...{ method: 'POST', body: { id: crypto.randomUUID() } },
      });
      done(what === 'pause' ? 'Plan paused' : 'Plan goes on');
    }, setProblem);
  };

  return (
    <>
      <PageHeader back={GUESTS} title={nameOf(guest)} />
      <NeedsInternet>No internet. Meals can be used when it is back.</NeedsInternet>
      <Problem text={problem} />
      {current.length === 0 && <p className="text-title">No plan now</p>}
      {current.map((pass) => (
        <section key={pass.id} aria-label={pass.name} className="panel flex flex-col gap-3 p-4">
          <div className="flex items-end justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-title break-words">{pass.name}</h2>
              <p>{untilText(pass)}</p>
              <Hint>{timesText(pass.times)}</Hint>
            </div>
            <p className="shrink-0 text-right">
              <span className="figure block text-display">{pass.left}</span>
              <span className="text-on-surface-variant">of {mealsText(pass.meals)} left</span>
            </p>
          </div>
          {canServe && (
            <div className="flex flex-wrap gap-2">
              {serves && pass.state === 'running' && (
                <Button look="secondary" disabled={!may} onClick={() => step(pass, 'pause')}>
                  Pause
                </Button>
              )}
              {serves && pass.state === 'paused' && (
                <Button disabled={!may} onClick={() => step(pass, 'resume')}>
                  Go on
                </Button>
              )}
              <Button
                look="quiet"
                disabled={!online || busy}
                onClick={() => setOpen({ what: 'end', pass })}
              >
                End early
              </Button>
            </div>
          )}
        </section>
      ))}

      {serves && times.length > 0 && (
        <div className="flex flex-col gap-2">
          {hadToday.length > 0 && (
            <p className="text-label-lg">{timesText(hadToday)} was used today</p>
          )}
          {[...times]
            .sort((a, b) => Number(b === first) - Number(a === first))
            .map((time) => (
              <Button
                key={time}
                look={time === first && !hadToday.includes(time) ? 'primary' : 'secondary'}
                disabled={!may}
                onClick={() => use(time)}
              >
                Use 1 {time}
              </Button>
            ))}
        </div>
      )}
      {canSell && !guest.deleted && (
        <a
          href={`${GUESTS}/${guestId}/new`}
          className="flex min-h-touch items-center text-label-lg text-primary"
        >
          Add a new plan
        </a>
      )}

      <div className={LIST}>
        {!guest.deleted && (
          <button
            type="button"
            className={LINE}
            disabled={!online}
            onClick={() => setOpen({ what: 'code' })}
          >
            <Words name="Show the guest their code" />
          </button>
        )}
        <button
          type="button"
          className={LINE}
          disabled={!online}
          onClick={() => setOpen({ what: 'meals' })}
        >
          <Words name="Meals used" />
        </button>
      </div>
      {before.length > 0 && (
        <section aria-label="Earlier plans" className="flex flex-col gap-2">
          <h2 className="text-title">Earlier plans</h2>
          <ul className={LIST}>
            {before.map((pass) => (
              <li key={pass.id} className={LINE}>
                <Words
                  name={pass.name}
                  under={earlierText(pass)}
                  end={
                    canServe && pass.end === null && pass.left > 0 ? (
                      <Button
                        look="quiet"
                        disabled={!online}
                        aria-label={`Give money back for ${pass.name}`}
                        onClick={() => setOpen({ what: 'end', pass })}
                      >
                        Give money back
                      </Button>
                    ) : undefined
                  }
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      {open?.what === 'again' && (
        <AgainSheet {...open} guestId={guestId} onClose={close} onDone={done} />
      )}
      {open?.what === 'end' && <EndSheet pass={open.pass} onClose={close} onDone={done} />}
      {open?.what === 'back' && <BackSheet {...open} onClose={close} onDone={done} />}
      {open?.what === 'code' && <CodeSheet guestId={guestId} onClose={close} />}
      {open?.what === 'meals' && (
        <MealsSheet
          guestId={guestId}
          onClose={close}
          onBack={serves ? (id, words) => setOpen({ what: 'back', id, words }) : undefined}
        />
      )}
    </>
  );
}

const earlierText = (pass: Pass): string => {
  const { end, left, meals } = pass;
  const unused = left === 0 ? '' : `. ${left} of ${meals} not used`;
  if (end === null) return `${untilText(pass)}${pass.state === 'used_up' ? '' : unused}`;
  const money =
    end.refundPaise === 0 || end.refundHow === null
      ? 'nothing given back'
      : `${rupees(end.refundPaise)} given back, ${PAID_NAMES[end.refundHow]}`;
  return `Ended early on ${momentText(end.at)}: ${money}${unused}`;
};

interface SheetProps {
  readonly onClose: () => void;
  readonly onDone: (words: string) => void;
}

function AgainSheet({
  guestId,
  time,
  id,
  onClose,
  onDone,
}: SheetProps & { guestId: string; time: Time; id: string }) {
  const { can } = useSignedIn();
  const { run, busy } = useWork(REASONS);
  const [problem, setProblem] = useState<string>();
  const give = (approvalId: string) =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/meals`, {
        ...{ method: 'POST', recordId: id, body: { id, guestId, time, approvalId } },
      });
      onDone(`One more ${time} used`);
    }, setProblem);
  return (
    <Sheet open onClose={onClose} title={`They had ${time} today`}>
      <p>One more {time} today uses another meal of their plan.</p>
      <Problem text={problem} />
      {can(CORRECT) ? (
        <Button busy={busy} onClick={() => give(crypto.randomUUID())}>
          Use one more {time}
        </Button>
      ) : (
        <ManagerYes action={CORRECT} recordId={id} disabled={busy} onYes={give} />
      )}
    </Sheet>
  );
}

function EndSheet({ pass, onClose, onDone }: SheetProps & { pass: Pass }) {
  const { can } = useSignedIn();
  const { run, busy } = useWork(REASONS);
  const [reason, setReason] = useState<EndReason>('guest_asked');
  const [back, setBack] = useState(String(worthLeft(pass) / 100));
  const [how, setHow] = useState<Paid>(pass.paidHow);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const refundPaise = back.trim() === '' ? 0 : readRupees(back);
  const wrong =
    refundPaise === undefined
      ? 'Check the amount'
      : refundPaise > pass.pricePaise
        ? `They paid ${rupees(pass.pricePaise)}`
        : undefined;
  const end = (approvalId: string | null) =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/passes/${pass.id}/end`, {
        method: 'POST',
        body: {
          ...{ reason, refundPaise, approvalId },
          refundHow: refundPaise === 0 ? null : how,
        },
      });
      onDone('Plan ended');
    }, setProblem);
  if (asking && refundPaise !== undefined) {
    return (
      <Sheet open onClose={onClose} title="A manager has to agree">
        <p>
          {pass.name} ends, and {refundPaise === 0 ? 'nothing' : rupees(refundPaise)} is given back.
        </p>
        <Problem text={problem} />
        <ManagerYes
          action={CORRECT}
          recordId={pass.id}
          amountPaise={refundPaise}
          disabled={busy}
          onYes={end}
        />
      </Sheet>
    );
  }
  return (
    <Sheet open onClose={onClose} title={`End ${pass.name}`}>
      <p>
        {pass.left} of {mealsText(pass.meals)} left, {rupees(pass.pricePaise)} paid. This cannot be
        undone.
      </p>
      <Select label="Why" value={reason} options={options(END_NAMES)} onChange={setReason} />
      <Field
        label="Money to give back"
        prefix="₹"
        inputMode="decimal"
        autoComplete="off"
        maxLength={12}
        value={back}
        error={wrong}
        hint="What the unused meals cost. Change it as you agreed."
        onChange={(e) => setBack(e.target.value)}
      />
      {refundPaise !== 0 && (
        <Pick label="Given back by" value={how} options={options(PAID_NAMES)} onChange={setHow} />
      )}
      <Problem text={problem} />
      <Button
        look="danger"
        busy={busy}
        disabled={wrong !== undefined}
        onClick={() => (can(CORRECT) ? end(null) : setAsking(true))}
      >
        End the plan
      </Button>
    </Sheet>
  );
}

function BackSheet({ id, words, onClose, onDone }: SheetProps & { id: string; words: string }) {
  const { can } = useSignedIn();
  const { run, busy } = useWork(REASONS);
  const [reason, setReason] = useState<BackReason>('mistake');
  const [problem, setProblem] = useState<string>();
  const take = (approvalId: string | null) =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/meals/${id}/take-back`, {
        ...{ method: 'POST', body: { reason, approvalId } },
      });
      onDone('Meal taken back');
    }, setProblem);
  return (
    <Sheet open onClose={onClose} title="Take back a meal">
      <p>{words}. They can use it again.</p>
      <Select label="Why" value={reason} options={options(BACK_NAMES)} onChange={setReason} />
      <Problem text={problem} />
      {can(CORRECT) ? (
        <Button busy={busy} onClick={() => take(null)}>
          Take back
        </Button>
      ) : (
        <ManagerYes action={CORRECT} recordId={id} disabled={busy} onYes={take} />
      )}
    </Sheet>
  );
}

function CodeSheet({ guestId, onClose }: { guestId: string; onClose: () => void }) {
  const [link, setLink] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const { run } = useWork(REASONS);
  const toast = useToast();
  useEffect(() => {
    void run(async () => {
      const { place, guest } = await callServer<{ place: string; guest: string }>(
        `${PATH}/guests/${guestId}/link`,
        { method: 'POST', body: {} },
      );
      setLink(`${dinerAddress(window.location)}/#/d/meal-plans/mine/${place}/${guest}`);
    }, setProblem);
    // Once: the sheet is opened anew each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guestId]);
  return (
    <Sheet open onClose={onClose} title="The guest’s code">
      <Problem text={problem} />
      {!link && !problem && <Loading />}
      {link && (
        <>
          <p>They scan this once and keep the page. At each meal you scan it from their phone.</p>
          <QrDisplay value={link} label="The guest’s code" />
          <Button
            look="secondary"
            onClick={() =>
              void copyText(link).then((ok) =>
                toast(ok ? 'Address copied' : 'Could not copy', { failed: !ok }),
              )
            }
          >
            Copy the address
          </Button>
        </>
      )}
    </Sheet>
  );
}

interface MealRow {
  readonly id: string;
  readonly day: string;
  readonly time: Time;
  readonly usedAt: string;
  readonly plan: string;
  readonly by: string | null;
  readonly back: BackReason | null;
}

function MealsSheet({
  guestId,
  onClose,
  onBack,
}: {
  guestId: string;
  onClose: () => void;
  onBack: ((id: string, words: string) => void) | undefined;
}) {
  const [limit, setLimit] = useState(20);
  const { data, error, reload } = useServer<{ meals: MealRow[]; total: number }>(
    `${PATH}/guests/${guestId}/meals?limit=${limit}`,
  );
  return (
    <Sheet open onClose={onClose} title="Meals used">
      {!data ? (
        <Waiting error={error} reload={reload} what="the meals" />
      ) : data.total === 0 ? (
        <Hint>No meal used yet.</Hint>
      ) : (
        <>
          <ul className="divide-y divide-outline-variant">
            {data.meals.map((one) => {
              const words = `${timesText([one.time])} on ${dayInWords(one.day)}`;
              return (
                <li key={one.id} className="flex min-h-14 items-center gap-3 py-2">
                  <Words
                    name={<span className={one.back ? 'line-through' : ''}>{words}</span>}
                    under={`${momentText(one.usedAt)}${one.by === null ? '' : `, by ${one.by}`}`}
                    end={
                      one.back ? (
                        <span className="text-on-surface-variant">Taken back</span>
                      ) : onBack ? (
                        <Button
                          look="quiet"
                          aria-label={`Take back ${words}`}
                          onClick={() => onBack(one.id, words)}
                        >
                          Take back
                        </Button>
                      ) : undefined
                    }
                  />
                </li>
              );
            })}
          </ul>
          {data.total > data.meals.length && limit < 100 && (
            <Button look="secondary" onClick={() => setLimit(100)}>
              Show more
            </Button>
          )}
        </>
      )}
    </Sheet>
  );
}
