import {
  callServer,
  useDeviceRecords,
  useOnline,
  useServer,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import {
  CARD,
  copyText,
  dayInWords,
  dinerAddress,
  Hint,
  ManagerYes,
  NeedsInternet,
  Problem,
  readRupees,
  ROW,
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
import { useEffect, useState } from 'react';
import { Arrive, Stamps, themeClass } from './look';
import {
  birthdayText,
  CARDS,
  MONTHS,
  nameOf,
  PATH,
  stampsText,
  timeText,
  type CardView,
  type Reward,
  type Rules,
} from './model';
import { REASONS } from './reasons';

type Open =
  | { what: 'use'; reward: Reward }
  | { what: 'back'; kind: 'stamp' | 'reward'; id: string; words: string }
  | { what: 'stamp' | 'show' | 'birthday' | 'stamps' };

function isFor(body: unknown, { cardId, code }: CardView): boolean {
  const { card } = body as { card?: { cardId?: string; code?: string } };
  return card?.cardId === cardId || card?.code === code;
}

/** One guest's card: its stamps, what can be given now, and what was given before. */
export function CardPage({
  cardId,
  landed,
  canChange,
}: {
  cardId: string;
  landed: boolean;
  canChange: ScreenProps['canChange'];
}) {
  const { data, error, reload } = useServer<{ card: CardView }>(`${PATH}/cards/${cardId}`, {
    live: true,
  });
  const rules = useServer<{ rules: Rules | null }>(`${PATH}/rules`).data?.rules;
  const { isOn } = useSignedIn();
  const online = useOnline();
  const { run, busy } = useWork(REASONS);
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const done = () => {
    close();
    reload();
  };
  // Stamps that this device saved without internet. Nobody hears of it when they arrive, so look again.
  const saved = useDeviceRecords() ?? [];
  const sent = saved.filter((r) => r.sentAt !== undefined).length;
  useEffect(() => {
    if (sent > 0) reload({ background: true });
  }, [sent, reload]);
  const card = data?.card;
  // What the stamp did, as it was when the page opened: null for a card that is not full.
  const [filled, setFilled] = useState<Reward | null>();
  if (landed && card && filled === undefined) {
    const [newest] = card.rewards;
    setFilled(card.stamps === 0 && newest?.kind === 'full_card' ? newest : null);
  }
  const title = card ? nameOf(card) : 'Punch card';
  if (!card || rules === undefined) {
    return (
      <>
        <PageHeader back={CARDS} title={title} />
        <Waiting error={error} reload={reload} what="the card" />
      </>
    );
  }
  const needed = card.stampsNeeded ?? 0;
  const earned = filled ? card.rewards.find((r) => r.id === filled.id) : undefined;
  const changes = canChange && online && !card.deleted;
  const full = needed > 0 && card.stamps >= needed;
  const byBill = isOn('billing');
  const post = (path: string, body: object = {}) =>
    void run(async () => {
      await callServer(`${PATH}/cards/${cardId}/${path}`, { method: 'POST', body });
      reload();
    });

  return (
    <>
      <PageHeader back={CARDS} title={title} />
      <NeedsInternet>No internet. This card may have changed.</NeedsInternet>
      {saved.some((r) => r.sentAt === undefined && isFor(r.body, card)) && (
        <Hint>A stamp for this card is on this device and not sent yet.</Hint>
      )}
      <section
        aria-label="Stamps"
        className={`${themeClass(rules?.theme ?? 'plain')} flex flex-col gap-3`}
      >
        <p className="text-title">
          {earned ? 'Card full' : `${card.stamps} of ${stampsText(needed)}`}
        </p>
        <Stamps
          stamps={earned ? needed : card.stamps}
          needed={needed}
          from={(earned ? needed : card.stamps) - (landed ? 1 : 0)}
        />
        {rules && <p>{rules.reward}</p>}
      </section>
      {(earned || filled === null) && (
        <Arrive>
          <p className="text-heading">
            {earned ? `Reward earned: ${earned.words}` : 'Stamp given'}
          </p>
        </Arrive>
      )}

      {card.rewards.length > 0 && (
        <section aria-label="Rewards" className={CARD}>
          {card.rewards.map((reward) => (
            <div key={reward.id} className="flex flex-col gap-2 p-4">
              <p className="text-label-lg">{reward.words}</p>
              <p className="text-on-surface-variant">
                {reward.lastDay === null ? 'Ready to use' : `Until ${dayInWords(reward.lastDay)}`}
              </p>
              {changes && (
                <div className="flex gap-2">
                  <Button className="grow" onClick={() => setOpen({ what: 'use', reward })}>
                    Give this reward
                  </Button>
                  <Button
                    look="quiet"
                    onClick={() =>
                      setOpen({ what: 'back', kind: 'reward', id: reward.id, words: reward.words })
                    }
                  >
                    Take back
                  </Button>
                </div>
              )}
            </div>
          ))}
        </section>
      )}
      {changes && full && (
        <Button busy={busy} onClick={() => post('claim')}>
          Turn the stamps into the reward
        </Button>
      )}
      {changes && card.birthdayTreat && (
        <Button busy={busy} onClick={() => post('birthday-treat', { id: crypto.randomUUID() })}>
          Add the birthday treat
        </Button>
      )}

      {changes &&
        (byBill || isOn('orders') ? (
          <Hint>To stamp, open the {byBill ? 'bill' : 'order'} and tap Stamp punch card.</Hint>
        ) : (
          <Button onClick={() => setOpen({ what: 'stamp' })}>Give a stamp</Button>
        ))}
      <div className={CARD}>
        {!card.deleted && (
          <button
            type="button"
            className={ROW}
            disabled={!online}
            onClick={() => setOpen({ what: 'show' })}
          >
            Show the card to the guest
          </button>
        )}
        {!card.deleted && (
          <button
            type="button"
            className={`${ROW} justify-between`}
            disabled={!changes}
            onClick={() => setOpen({ what: 'birthday' })}
          >
            Birthday
            <span className="text-on-surface-variant">
              {card.birthday === null ? 'Not given' : birthdayText(card.birthday)}
            </span>
          </button>
        )}
        <button
          type="button"
          className={ROW}
          disabled={!online}
          onClick={() => setOpen({ what: 'stamps' })}
        >
          Earlier stamps
        </button>
      </div>

      {open?.what === 'use' && (
        <UseSheet card={card} reward={open.reward} onClose={close} onDone={done} />
      )}
      {open?.what === 'back' && <TakeBackSheet {...open} onClose={close} onDone={done} />}
      {open?.what === 'stamp' && (
        <TypedStamp
          cardId={cardId}
          smallest={rules?.minSpendPaise ?? null}
          onClose={close}
          onDone={done}
        />
      )}
      {open?.what === 'show' && <ShowSheet cardId={cardId} onClose={close} />}
      {open?.what === 'birthday' && <BirthdaySheet card={card} onClose={close} onDone={done} />}
      {open?.what === 'stamps' && (
        <StampsSheet
          cardId={cardId}
          onClose={close}
          onBack={
            changes ? (id, words) => setOpen({ what: 'back', kind: 'stamp', id, words }) : undefined
          }
        />
      )}
    </>
  );
}

/** Staff look at who is there. Nobody pays for a message. */
function UseSheet({
  card,
  reward,
  onClose,
  onDone,
}: {
  card: CardView;
  reward: Reward;
  onClose: () => void;
  onDone: () => void;
}) {
  const { run, busy } = useWork(REASONS);
  const { can } = useSignedIn();
  const toast = useToast();
  const [id] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  const [phone, setPhone] = useState<string>();
  return (
    <Sheet open onClose={onClose} title={reward.words}>
      <p>
        Is this {nameOf(card)}’s card? Ask for their name or the last digits of their phone number.
      </p>
      {phone !== undefined && <p className="text-title">{phone}</p>}
      {phone === undefined && card.hasPhone && can('customers.phone') && (
        <Button
          look="quiet"
          onClick={() =>
            void run(async () => {
              const answer = await callServer<{ phone: string | null }>(
                `/api/customers/${card.customerId}/phone`,
                { method: 'POST', body: {} },
              );
              setPhone(answer.phone ?? 'No number');
            }, setProblem)
          }
        >
          Show their number
        </Button>
      )}
      <Problem text={problem} />
      <Button
        busy={busy}
        onClick={() =>
          void run(async () => {
            setProblem(undefined);
            await callServer(`${PATH}/rewards/${reward.id}/use`, {
              method: 'POST',
              body: { id, personConfirmed: true },
            });
            toast('Reward given');
            onDone();
          }, setProblem)
        }
      >
        Yes, give the reward
      </Button>
    </Sheet>
  );
}

const WHY = [
  { value: 'mistake', label: 'A mistake' },
  { value: 'wrong_card', label: 'Wrong card' },
  { value: 'given_twice', label: 'Given twice' },
  { value: 'order_cancelled', label: 'The order was cancelled' },
  { value: 'misuse', label: 'Misuse' },
] as const;

function TakeBackSheet({
  kind,
  id: about,
  words,
  onClose,
  onDone,
}: {
  kind: 'stamp' | 'reward';
  id: string;
  words: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { can } = useSignedIn();
  const { run, busy } = useWork(REASONS);
  const [id] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState<(typeof WHY)[number]['value']>('mistake');
  const [problem, setProblem] = useState<string>();
  const take = (approvalId: string | null) =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/${kind}s/${about}/take-back`, {
        method: 'POST',
        body: { id, reason, ...(approvalId === null ? {} : { approvalId }) },
      });
      onDone();
    }, setProblem);
  return (
    <Sheet
      open
      onClose={onClose}
      title={kind === 'stamp' ? 'Take back a stamp' : 'Take back a reward'}
    >
      <p>{words}</p>
      {kind === 'reward' && <Hint>Its stamps do not come back.</Hint>}
      <Select label="Why" value={reason} options={WHY} onChange={setReason} />
      <Problem text={problem} />
      {can('stamps.take_back') ? (
        <Button busy={busy} onClick={() => take(null)}>
          Take back
        </Button>
      ) : (
        <ManagerYes action="stamps.take_back" recordId={about} disabled={busy} onYes={take} />
      )}
    </Sheet>
  );
}

/** Only where neither Orders nor Billing is on. */
function TypedStamp({
  cardId,
  smallest,
  onClose,
  onDone,
}: {
  cardId: string;
  smallest: number | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const { run, busy } = useWork(REASONS);
  const [id] = useState(() => crypto.randomUUID());
  const [reference, setReference] = useState('');
  const [spent, setSpent] = useState('');
  const [problem, setProblem] = useState<string>();
  const spentPaise = readRupees(spent);
  return (
    <Sheet open onClose={onClose} title="Give a stamp">
      <Field
        label="Bill number"
        data-autofocus
        autoComplete="off"
        maxLength={30}
        value={reference}
        onChange={(e) => setReference(e.target.value)}
      />
      {smallest !== null && (
        <Field
          label="Amount of the bill"
          prefix="₹"
          inputMode="decimal"
          autoComplete="off"
          hint={`At least ${rupees(smallest)} for a stamp.`}
          value={spent}
          onChange={(e) => setSpent(e.target.value)}
        />
      )}
      <Problem text={problem} />
      <Button
        busy={busy}
        disabled={reference.trim() === '' || (smallest !== null && spentPaise === undefined)}
        onClick={() =>
          void run(async () => {
            setProblem(undefined);
            await callServer(`${PATH}/stamps`, {
              method: 'POST',
              body: {
                id,
                card: { cardId },
                reference,
                ...(smallest === null ? {} : { spentPaise }),
              },
            });
            onDone();
          }, setProblem)
        }
      >
        Give the stamp
      </Button>
    </Sheet>
  );
}

function ShowSheet({ cardId, onClose }: { cardId: string; onClose: () => void }) {
  const [link, setLink] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const { run } = useWork(REASONS);
  const toast = useToast();
  useEffect(() => {
    void run(async () => {
      const { place, card } = await callServer<{ place: string; card: string }>(
        `${PATH}/cards/${cardId}/link`,
        { method: 'POST', body: {} },
      );
      setLink(`${dinerAddress(window.location)}/#/d/punch-card/card/${place}/${card}`);
    }, setProblem);
    // Once: the sheet is opened anew each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId]);
  return (
    <Sheet open onClose={onClose} title="The guest’s card">
      <Problem text={problem} />
      {!link && !problem && <Loading />}
      {link && (
        <>
          <p>They scan this once and keep the page. Next time you scan it from their phone.</p>
          <QrDisplay value={link} label="The guest’s card" />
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

const DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, '0'));

/** Day and month. Nobody here needs the year. */
function BirthdaySheet({
  card,
  onClose,
  onDone,
}: {
  card: CardView;
  onClose: () => void;
  onDone: () => void;
}) {
  const [month, setMonth] = useState(card.birthday?.slice(0, 2) ?? '01');
  const [day, setDay] = useState(card.birthday?.slice(3) ?? '01');
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork(REASONS);
  const real =
    new Date(Date.UTC(2000, Number(month) - 1, Number(day))).getUTCDate() === Number(day);
  const save = (birthday: string | null) =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/cards/${card.cardId}/birthday`, {
        method: 'PUT',
        body: { birthday },
      });
      onDone();
    }, setProblem);
  return (
    <Sheet open onClose={onClose} title="Birthday">
      <Hint>Only if they want to tell you. The year is not needed.</Hint>
      <div className="grid grid-cols-2 gap-2">
        <Select
          label="Day"
          value={day}
          options={DAYS.map((value) => ({ value, label: String(Number(value)) }))}
          onChange={setDay}
        />
        <Select
          label="Month"
          value={month}
          options={MONTHS.map((label, i) => ({ value: String(i + 1).padStart(2, '0'), label }))}
          onChange={setMonth}
        />
      </div>
      <Problem text={real ? problem : 'There is no such day.'} />
      <Button busy={busy} disabled={!real} onClick={() => save(`${month}-${day}`)}>
        Save
      </Button>
      {card.birthday !== null && (
        <Button look="quiet" busy={busy} onClick={() => save(null)}>
          Remove the birthday
        </Button>
      )}
    </Sheet>
  );
}

interface StampRow {
  id: string;
  reference: string | null;
  spentPaise: number | null;
  givenAt: string;
  takenBack: { at: string } | null;
}

function StampsSheet({
  cardId,
  onClose,
  onBack,
}: {
  cardId: string;
  onClose: () => void;
  onBack: ((id: string, words: string) => void) | undefined;
}) {
  const { data, error, reload } = useServer<{ stamps: StampRow[] }>(
    `${PATH}/cards/${cardId}/stamps?limit=50`,
  );
  return (
    <Sheet open onClose={onClose} title="Earlier stamps">
      {!data ? (
        <Waiting error={error} reload={reload} what="the stamps" />
      ) : data.stamps.length === 0 ? (
        <Hint>No stamps yet.</Hint>
      ) : (
        <ul className={CARD}>
          {data.stamps.map((s) => {
            const words = [
              timeText(s.givenAt),
              s.reference === null ? undefined : `bill ${s.reference}`,
              s.spentPaise === null ? undefined : rupees(s.spentPaise),
            ]
              .filter(Boolean)
              .join(', ');
            return (
              <li key={s.id} className={ROW}>
                <span className={`min-w-0 grow ${s.takenBack ? 'line-through' : ''}`}>{words}</span>
                {s.takenBack ? (
                  <span className="shrink-0 text-on-surface-variant">Taken back</span>
                ) : (
                  onBack && (
                    <Button
                      look="quiet"
                      aria-label={`Take back the stamp of ${words}`}
                      onClick={() => onBack(s.id, words)}
                    >
                      Take back
                    </Button>
                  )
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
  );
}
