import { LIST } from '../base/parts';
import { day, type AgreedFeature } from './data';

function note({ kind, trialEndsAt }: AgreedFeature, isNew: boolean, at: number): string {
  if (trialEndsAt !== null) {
    const over = new Date(trialEndsAt).getTime() <= at;
    return `${over ? 'Trial ended' : 'Free until'} ${day(trialEndsAt)}`;
  }
  return kind === 'free' ? 'Free' : isNew ? 'New' : '';
}

/** What the restaurant gets. Only the total has a price, so no line does. */
export function FeatureList({
  features,
  before,
  at,
}: {
  features: readonly AgreedFeature[];
  /** What was agreed to last, to point out what is new. */
  before?: readonly AgreedFeature[] | undefined;
  /** The moment it is about: the day of the yes, or now. */
  at: number;
}) {
  return (
    <ul aria-label="Features" className={LIST}>
      {features.map((f) => (
        <li key={f.dock} className="flex min-h-12 items-center justify-between gap-3 px-4 py-2">
          <span>{f.name}</span>
          <span className="text-right text-on-surface-variant">
            {note(f, before !== undefined && !before.some((b) => b.dock === f.dock), at)}
          </span>
        </li>
      ))}
    </ul>
  );
}
