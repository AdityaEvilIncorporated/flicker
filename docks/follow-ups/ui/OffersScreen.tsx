import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import {
  CARD,
  Hint,
  NeedsInternet,
  Problem,
  rupees,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import { Button, Empty, PageHeader, Sheet, useToast } from '@flicker/ui';
import { useState } from 'react';
import { AUTOMATIC_FOOTER, automaticMessage } from '../automatic';
import { dayText } from '../gift';
import { AWAY_DAYS, FIRST_GIFT, OFFER_DAYS, OFFER_WORDS, REGULAR, wholeMessage } from '../rules';
import { GiftFields, giftForm, readGift, sampleGift } from './Gift';
import { OFFERS, PATH, type Audience, type OfferPlan, type ShownOffer } from './model';
import { REASONS } from './reasons';

const AUDIENCES: Readonly<Record<Audience, { title: string; hint: string }>> = {
  all: { title: 'Everybody', hint: 'All who agreed to messages' },
  regulars: {
    title: 'Regulars',
    hint: `Here on ${REGULAR.visits} days or more in the last ${REGULAR.days}`,
  },
  away: { title: 'Not here for a while', hint: `No visit in the last ${AWAY_DAYS} days` },
};
interface Answer {
  readonly plan: OfferPlan;
  readonly offers: readonly ShownOffer[];
}

/** An offer to many guests at once: what was sent, and `offers/new` for the next one. */
export default function OffersScreen({ canChange, canFinish, rest }: ScreenProps) {
  const { data, error, reload } = useServer<Answer>(`${PATH}/offers`, { live: true });
  return (
    <div className="column flex flex-col gap-4">
      <NeedsInternet>No internet. An offer needs a connection.</NeedsInternet>
      {!data ? (
        <Waiting error={error} reload={reload} what="the offers" />
      ) : rest === 'new' ? (
        <NewOffer plan={data.plan} canChange={canChange} onSent={reload} />
      ) : data.offers.length === 0 ? (
        <Empty
          title="No offer sent yet"
          action={canChange && <Button onClick={toNew}>New offer</Button>}
        >
          Send a discount or a free dish to everybody who agreed, to your regulars, or to guests who
          stayed away.
        </Empty>
      ) : (
        <>
          {canChange && <Button onClick={toNew}>New offer</Button>}
          <ul aria-label="Offers sent" className={CARD}>
            {data.offers.map((offer) => (
              <OfferRow key={offer.id} offer={offer} canStop={canFinish} reload={reload} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
const toNew = () => (window.location.hash = `${OFFERS}/new`);

const many = (n: number, what: string) =>
  `${n.toLocaleString('en-IN')} ${what}${n === 1 ? '' : 's'}`;

function OfferRow({
  offer: { id, words, audience, day, guests, sent, state },
  canStop,
  reload,
}: {
  offer: ShownOffer;
  canStop: boolean;
  reload: () => void;
}) {
  const online = useOnline();
  const { run, busy } = useWork(REASONS);
  const going = state === 'going' && sent < guests;
  return (
    <li className="flex items-center justify-between gap-3 px-4 py-3">
      <span className="flex min-w-0 flex-col">
        <span className="break-words text-label-lg">{words}</span>
        <span className="text-on-surface-variant">
          {AUDIENCES[audience].title}, {dayText(day)}
        </span>
        <span className="text-on-surface-variant">
          {sent} of {guests} sent{state === 'stopped' ? ', then stopped' : ''}
        </span>
      </span>
      {going && (
        <Button
          look="secondary"
          className="shrink-0"
          busy={busy}
          disabled={!canStop || !online}
          aria-label={`Stop sending: ${words}`}
          onClick={() =>
            void run(async () => {
              await callServer(`${PATH}/offers/${id}/stop`, { method: 'POST', body: {} });
              reload();
            })
          }
        >
          Stop
        </Button>
      )}
    </li>
  );
}

function NewOffer({
  plan,
  canChange,
  onSent,
}: {
  plan: OfferPlan;
  canChange: boolean;
  onSent: () => void;
}) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [id] = useState(() => crypto.randomUUID());
  const [audience, setAudience] = useState<Audience>('all');
  const [form, setForm] = useState(() => giftForm(FIRST_GIFT));
  const [sure, setSure] = useState(false);
  const [problem, setProblem] = useState<string>();
  if (!plan.canGive) {
    return (
      <>
        <PageHeader back={OFFERS} title="New offer" />
        <Empty title="Turn on Rewards first">
          Each guest gets a code of their own, and Rewards takes it off the bill.
        </Empty>
      </>
    );
  }
  const automatic = plan.way === 'automatic';
  const gift = readGift(form) ?? undefined;
  const guests = plan.counts.find((c) => c.audience === audience)?.guests ?? 0;
  const blocked = !automatic
    ? undefined
    : !plan.connected
      ? 'Messages cannot go by themselves now. Ask us about it.'
      : !plan.approved
        ? 'WhatsApp has not approved the words of an offer yet. Try again tomorrow.'
        : guests > plan.left
          ? `Only ${many(plan.left, 'message')} are left this month. Choose fewer guests, or ask us for more.`
          : undefined;
  const cost = automatic
    ? `${many(guests, 'message')}, ${rupees(guests * plan.messagePaise)} at WhatsApp’s price before tax. ${many(plan.left, 'message')} left this month.`
    : `${many(guests, 'message')}, free, as your staff send them. They wait in Messages to send.`;
  const off = !canChange || !online || busy;
  const send = () =>
    void run(
      async () => {
        setProblem(undefined);
        await callServer(`${PATH}/offers`, {
          method: 'POST',
          body: { id, audience, gift, guests },
        });
        toast(automatic ? 'The offer is on its way' : 'The offer is in Messages to send');
        onSent();
        window.location.hash = OFFERS;
      },
      (words) => {
        setSure(false);
        setProblem(words);
        onSent();
      },
    );
  return (
    <>
      <PageHeader back={OFFERS} title="New offer" />
      <fieldset className="flex flex-col gap-2" disabled={off}>
        <legend className="pb-2 text-label-lg">Who gets it</legend>
        <div className={CARD}>
          {plan.counts.map((c) => (
            <label
              key={c.audience}
              className="flex min-h-touch cursor-pointer items-center gap-3 px-4 py-2"
            >
              <input
                type="radio"
                name="audience"
                value={c.audience}
                checked={audience === c.audience}
                onChange={() => setAudience(c.audience)}
                className="size-5 shrink-0 accent-primary"
              />
              <span className="flex min-w-0 grow flex-col">
                <span className="text-label-lg">{AUDIENCES[c.audience].title}</span>
                <span className="text-on-surface-variant">
                  {automatic && c.audience === 'all'
                    ? 'All who opened your chat on WhatsApp'
                    : AUDIENCES[c.audience].hint}
                </span>
              </span>
              <span className="shrink-0">{c.guests.toLocaleString('en-IN')}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <GiftFields form={form} onChange={setForm} disabled={off} mayBeNone={false} />
      {gift !== undefined && (
        <section aria-labelledby="example" className="flex flex-col gap-1">
          <h2 id="example" className="text-label-lg">
            How it looks
          </h2>
          <p className="panel p-4 break-words whitespace-pre-line">
            {automatic
              ? `${automaticMessage('offer', {
                  ...{ name: 'Meera', restaurant: 'your restaurant', gift: sampleGift(gift) },
                })}\n\n${AUTOMATIC_FOOTER}`
              : wholeMessage(OFFER_WORDS, {
                  ...{ name: 'Meera', restaurant: 'your restaurant', page: '(link)' },
                  gift: sampleGift(gift),
                })}
          </p>
        </section>
      )}
      <p role="status">{cost}</p>
      <Hint>
        {`Nobody gets more than one message a day, so it can take up to ${OFFER_DAYS} days.`}
      </Hint>
      <Problem text={problem ?? blocked} />
      <Button
        disabled={off || gift === undefined || guests === 0 || blocked !== undefined}
        onClick={() => setSure(true)}
      >
        {guests === 0 ? 'No guests to send it to' : `Send to ${many(guests, 'guest')}`}
      </Button>
      <Sheet open={sure} onClose={() => setSure(false)} title={`Send to ${many(guests, 'guest')}?`}>
        <div className="flex flex-col gap-4">
          <p>{cost}</p>
          <p>What is sent cannot be taken back. You can stop the rest.</p>
          <Button busy={busy} disabled={off} onClick={send}>
            Send the offer
          </Button>
        </div>
      </Sheet>
    </>
  );
}
