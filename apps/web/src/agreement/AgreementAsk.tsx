import { useServer } from '@flicker/dock-sdk/ui';
import { rupees } from '../base-records/words';
import { LinkRow, LIST } from '../base/parts';
import { AGREEMENT_HASH, AGREEMENT_PATH, type Agreement } from './data';

/** On the owner's Home while something waits for their yes. Everything goes on working meanwhile. */
export function AgreementAsk() {
  const { data } = useServer<Agreement>(AGREEMENT_PATH);
  if (!data?.offer) return null;
  return (
    <div>
      <ul aria-label="To agree to" className={LIST}>
        <LinkRow
          href={`${AGREEMENT_HASH}/new`}
          title="Agree to your features and price"
          note={`${rupees(data.offer.monthPaise)} a month`}
        />
      </ul>
      <p className="mt-2 text-caption text-on-surface-variant">
        Everything goes on working until you answer.
      </p>
    </div>
  );
}
