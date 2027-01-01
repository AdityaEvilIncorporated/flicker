import { Chip, Empty } from '@flicker/ui';
import { useLoad } from '../api';
import { Panel, Ready, Row, Rows } from '../parts';
import type { AgreementsPage, AgreedFeature } from '../types';
import { day, dayAndTime, rupees } from '../words';

const TEXT_NAMES: Record<string, string> = {
  terms: 'Terms',
  privacy: 'Privacy',
  refunds: 'Refunds',
};

const featureText = ({ name, kind, trialEndsAt }: AgreedFeature) =>
  trialEndsAt
    ? `${name} on trial until ${day(trialEndsAt)}`
    : kind === 'free'
      ? `${name} free`
      : name;

/** What the owner said yes to. It can be read here and never changed. */
export function Agreements({ id }: { id: string }) {
  const page = useLoad<AgreementsPage>(`restaurants/${id}/agreements`);
  return (
    <Ready from={page}>
      {({ waiting, texts, entries, signup }) => (
        <div className="flex flex-col gap-4">
          {waiting && (
            <div className="flex flex-col items-start gap-2">
              <Chip
                status="newOrder"
                label={entries.length > 0 ? 'New price not agreed yet' : 'Not agreed yet'}
              />
              <p className="text-on-surface-variant">
                {rupees(waiting.monthPaise)} a month
                {waiting.setupPaise !== null &&
                  waiting.setupPaise > 0 &&
                  ` and ${rupees(waiting.setupPaise)} once for the setup`}{' '}
                {waiting.setupPaise ? 'were' : 'was'} offered on {day(waiting.since)}. A higher
                price or a new feature counts as due only after the owner’s yes.
              </p>
            </div>
          )}
          {texts.length > 0 && (
            <div className="flex flex-col items-start gap-2">
              <Chip status="newOrder" label="New terms not agreed yet" />
              <p className="text-on-surface-variant">
                {texts
                  .map(
                    (t) => `${TEXT_NAMES[t.page] ?? t.page} v${t.number} from ${day(t.startsOn)}`,
                  )
                  .join(', ')}
              </p>
            </div>
          )}
          {entries.length === 0 && !signup ? (
            <Empty title="Nothing agreed yet">The owner is asked when they open the app.</Empty>
          ) : (
            <Panel>
              <Rows>
                {entries.map((e) => (
                  <Row
                    key={e.id}
                    title={`${rupees(e.monthPaise)} a month${e.setupPaise > 0 ? `, ${rupees(e.setupPaise)} once for the setup` : ''}`}
                    text={
                      <>
                        <span className="block">{e.features.map(featureText).join(', ')}</span>
                        <span className="block">
                          {dayAndTime(e.acceptedAt)}, {e.acceptedEmail}
                          {e.signatory && ` (${e.signatory})`}
                        </span>
                        {e.notes && (
                          <span className="block whitespace-pre-line wrap-anywhere">{e.notes}</span>
                        )}
                        <span className="block">
                          Terms v{e.versions.terms}, privacy v{e.versions.privacy}
                          {e.versions.refunds !== null && `, refunds v${e.versions.refunds}`}
                        </span>
                      </>
                    }
                  />
                ))}
                {signup && (
                  <Row
                    title="Sign-up"
                    text={
                      <>
                        <span className="block">
                          {dayAndTime(signup.at)}, {signup.email}
                        </span>
                        {signup.terms !== null && signup.privacy !== null && (
                          <span className="block">
                            Terms v{signup.terms}, privacy v{signup.privacy}
                          </span>
                        )}
                      </>
                    }
                  />
                )}
              </Rows>
            </Panel>
          )}
        </div>
      )}
    </Ready>
  );
}
