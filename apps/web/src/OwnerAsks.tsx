import { AgreementAsk } from './agreement/AgreementAsk';
import { LegalAsk } from './legal/LegalAsk';
import { OwnerRows } from './setup/OwnerRows';

/** What waits for the owner, on their Home. A file of its own, so that no other role loads it. */
export default function OwnerAsks({ ownDevice }: { ownDevice: boolean }) {
  return (
    <>
      {ownDevice && <AgreementAsk />}
      {ownDevice && <OwnerRows />}
      <LegalAsk />
    </>
  );
}
