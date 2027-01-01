import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { CARD, Hint, NeedsInternet, ROW, Waiting } from '@flicker/dock-sdk/counter';
import { Button, Empty, PageHeader } from '@flicker/ui';
import { OFFERS, PATH, type ShownOffer } from './model';
import { KINDS, OfferForm, type Kind } from './OfferForm';
import { offText, whenText } from './words';

/** The list, a new offer, or one that is there: what follows `offers/` says which. */
export default function OffersScreen({ canChange, rest }: ScreenProps) {
  const [first = '', second = ''] = rest.split('/');
  const { data, error, reload } = useServer<{ offers: ShownOffer[] }>(`${PATH}/offers`, {
    live: true,
  });
  const offer = data?.offers.find((o) => o.offerId === first);
  const isNew = first === 'new' && canChange;
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <NeedsInternet>No internet. Changing an offer needs a connection.</NeedsInternet>
      {isNew && second in KINDS ? (
        <OfferForm key={second} kind={second as Kind} canChange />
      ) : isNew ? (
        <ChooseKind />
      ) : !data ? (
        <Waiting error={error} reload={reload} what="the offers" />
      ) : first !== '' ? (
        offer ? (
          <OfferForm key={first} kind={offer.kind} offer={offer} canChange={canChange} />
        ) : (
          <>
            <PageHeader back={OFFERS} title="Offer" />
            <Empty title="This offer is not there">Go back to the list.</Empty>
          </>
        )
      ) : (
        <List offers={data.offers} canChange={canChange} />
      )}
    </div>
  );
}

function ChooseKind() {
  return (
    <>
      <PageHeader back={OFFERS} title="What kind of offer?" />
      <ul className={CARD}>
        {Object.entries(KINDS).map(([kind, { title, hint }]) => (
          <li key={kind}>
            <a href={`${OFFERS}/new/${kind}`} className={ROW}>
              <span className="flex flex-col">
                <span className="text-label-lg">{title}</span>
                <span className="text-on-surface-variant">{hint}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

function List({ offers, canChange }: { offers: readonly ShownOffer[]; canChange: boolean }) {
  const isOver = (o: ShownOffer) =>
    (o.lastDay !== null && o.lastDay < today()) ||
    (o.totalLimit !== null && o.used >= o.totalLimit);
  return (
    <>
      {offers.length === 0 ? (
        <Empty title="No offers yet">
          A percentage off on quiet afternoons, a coupon for new guests, or something after every
          tenth visit.
        </Empty>
      ) : (
        <ul aria-label="Offers" className={CARD}>
          {offers.map((o) => (
            <li key={o.offerId}>
              <a href={`${OFFERS}/${o.offerId}`} className={`${ROW} justify-between`}>
                <span className="flex min-w-0 flex-col">
                  <span className="break-words text-label-lg">{o.name}</span>
                  <span className="text-on-surface-variant">
                    {[offText(o), o.code === null ? undefined : `code ${o.code}`, whenText(o)]
                      .filter((part) => part !== undefined)
                      .join('. ')}
                  </span>
                </span>
                <span className="shrink-0 text-on-surface-variant">
                  {!o.active ? 'Off' : isOver(o) ? 'Ended' : o.used > 0 ? `Used ${o.used}` : 'On'}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {canChange && (
        <Button onClick={() => (window.location.hash = `${OFFERS}/new`)}>Add an offer</Button>
      )}
      {offers.length > 0 && <Hint>A bill can have one of these, or points, not both.</Hint>}
    </>
  );
}
