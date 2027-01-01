import {
  callServer,
  isNoAnswer,
  replacePage,
  useDevice,
  useOnline,
  useServer,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import {
  ANSWER_MS,
  CARD,
  CodeCamera,
  GuestPicker,
  Hint,
  NeedsInternet,
  Problem,
  ROW,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import { Button, PageHeader } from '@flicker/ui';
import { ChevronRight, ScanLine } from 'lucide-react';
import { useState } from 'react';
import { CardPage } from './CardPage';
import { cardHref, CARDS, nameOf, PATH, readCard, stampedHref, type CardView } from './model';
import { REASONS } from './reasons';

/** The list, one card, or the stamp for one bill or order: what follows `cards/` says which. */
export default function CardsScreen({ canChange, rest }: ScreenProps) {
  const [first = '', second = '', third = ''] = rest.split('/');
  const thing =
    first === 'for' && third !== '' && (second === 'bill' || second === 'order')
      ? { [`${second}Id`]: third }
      : undefined;
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      {thing && canChange ? (
        <StampFor key={third} thing={thing} />
      ) : first === '' || first === 'for' ? (
        <Start canChange={canChange} />
      ) : (
        <CardPage key={first} cardId={first} landed={second === 'stamped'} canChange={canChange} />
      )}
    </div>
  );
}

const ScanButton = ({ busy = false, onClick }: { busy?: boolean; onClick: () => void }) => (
  <Button busy={busy} onClick={onClick}>
    <span className="flex items-center gap-2">
      <ScanLine aria-hidden className="size-5" />
      Scan the guest’s card
    </span>
  </Button>
);

const goBack = () => window.history.back();

/** Their card, or a new one. */
const cardOf = async (customerId: string): Promise<CardView> => {
  const id = crypto.randomUUID();
  const { card } = await callServer<{ card: CardView }>(`${PATH}/cards`, {
    method: 'POST',
    body: { id, customerId },
  });
  return card;
};

/** Finds whose card it is, then stamps at once. Without internet a scanned card is stamped here. */
function StampFor({ thing }: { thing: Record<string, string> }) {
  const [scanning, setScanning] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState(false);
  // One id for this bill on this page: whatever arrives twice is one stamp.
  const [id] = useState(() => crypto.randomUUID());
  const { run, busy } = useWork(REASONS);
  const device = useDevice();
  const online = useOnline();

  const give = async (card: { cardId: string } | { code: string }) => {
    const body = { card, ...thing };
    if (!device || device.online()) {
      try {
        const { card: now } = await callServer<{ card: CardView }>(`${PATH}/stamps`, {
          method: 'POST',
          body: { id, ...body },
          ...(device ? { timeoutMs: ANSWER_MS } : {}),
        });
        return replacePage(stampedHref(now.cardId));
      } catch (error) {
        if (!device || !isNoAnswer(error)) throw error;
      }
    }
    await device.save('punch-card.stamp.give', body, id);
    setSaved(true);
  };
  const work = (task: () => Promise<void>) => {
    setProblem(undefined);
    void run(task, setProblem);
  };

  if (saved) {
    return (
      <>
        <PageHeader back={goBack} title="Stamp a card" />
        <p role="status" className="text-title">
          Stamp saved on this device
        </p>
        <Hint>It is sent when the internet is back. A reward it earns shows then.</Hint>
      </>
    );
  }
  return (
    <>
      <PageHeader back={goBack} title="Stamp a card" />
      <Problem text={problem} />
      {scanning ? (
        <>
          <CodeCamera
            read={readCard}
            onRead={(code) => {
              setScanning(false);
              work(() => give({ code }));
            }}
          />
          <Button look="secondary" onClick={() => setScanning(false)}>
            Search instead
          </Button>
        </>
      ) : (
        <>
          <ScanButton busy={busy} onClick={() => setScanning(true)} />
          {online ? (
            <GuestPicker
              busy={busy}
              onPick={(guest) =>
                work(async () => give({ cardId: (await cardOf(guest.id)).cardId }))
              }
            />
          ) : (
            <Hint>No internet. Scan their card, and the stamp is saved on this device.</Hint>
          )}
        </>
      )}
    </>
  );
}

function Start({ canChange }: { canChange: boolean }) {
  const [scanning, setScanning] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork(REASONS);
  const { can } = useSignedIn();
  const { data } = useServer<{ rules: object | null }>(`${PATH}/rules`);
  const find = (code: string) =>
    run(
      async () => {
        const { card } = await callServer<{ card: CardView | null }>(`${PATH}/cards/find`, {
          method: 'POST',
          body: { code },
        });
        if (card === null) setProblem('This card is not from this restaurant.');
        else window.location.hash = cardHref(card.cardId);
      },
      (words) => setProblem(words),
    );
  if (data?.rules === null) {
    return (
      <>
        <p className="text-title">The punch card is not set up yet</p>
        {can('docks.manage') ? (
          <a
            href="#/d/punch-card/rules"
            className="flex min-h-touch items-center text-label-lg text-primary underline"
          >
            Choose the stamps and the reward
          </a>
        ) : (
          <Hint>A manager can do it in Punch card rules.</Hint>
        )}
      </>
    );
  }
  return (
    <>
      <NeedsInternet>
        No internet. Open the bill to stamp a card. Rewards need a connection.
      </NeedsInternet>
      <Problem text={problem} />
      {scanning ? (
        <>
          <CodeCamera
            read={readCard}
            onRead={(code) => {
              setScanning(false);
              void find(code);
            }}
          />
          <Button look="secondary" onClick={() => setScanning(false)}>
            Search instead
          </Button>
        </>
      ) : (
        <>
          <ScanButton onClick={() => setScanning(true)} />
          <GuestPicker
            busy={busy}
            mayAdd={canChange}
            onPick={(guest) =>
              void run(
                async () => {
                  setProblem(undefined);
                  const { card } = await callServer<{ card: CardView | null }>(
                    `${PATH}/cards/find`,
                    { method: 'POST', body: { customerId: guest.id } },
                  );
                  if (card === null && !canChange) return setProblem('They have no card.');
                  window.location.hash = cardHref((card ?? (await cardOf(guest.id))).cardId);
                },
                (words) => setProblem(words),
              )
            }
          />
          <Newest />
        </>
      )}
    </>
  );
}

function Newest() {
  const { data, error, reload } = useServer<{ cards: CardView[]; total: number }>(
    `${PATH}/cards?limit=20`,
    { live: true },
  );
  if (!data) return <Waiting error={error} reload={reload} what="the cards" />;
  if (data.cards.length === 0) return <Hint>No cards yet. Add your first guest.</Hint>;
  return (
    <section aria-labelledby="newest" className="flex flex-col gap-2">
      <h2 id="newest" className="flex justify-between text-title">
        Newest cards
        <span className="text-body text-on-surface-variant">{data.total} in all</span>
      </h2>
      <ul className={CARD}>
        {data.cards.map((card) => (
          <li key={card.cardId}>
            <a href={`${CARDS}/${card.cardId}`} className={ROW}>
              <span className="min-w-0 grow truncate text-label-lg">{nameOf(card)}</span>
              <span className="shrink-0 text-on-surface-variant">
                {card.rewards.length > 0
                  ? 'Reward ready'
                  : `${card.stamps} of ${card.stampsNeeded ?? '?'}`}
              </span>
              <ChevronRight aria-hidden className="size-5 shrink-0" />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
