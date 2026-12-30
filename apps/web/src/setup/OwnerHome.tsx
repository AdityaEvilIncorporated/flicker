import { AgreementAsk } from '../agreement/AgreementAsk';
import { LegalAsk } from '../legal/LegalAsk';
import { OwnerRows } from './OwnerRows';

/** What waits for the owner, on their Home. Loaded for the owner alone. */
export default function OwnerHome({ ownDevice }: { ownDevice: boolean }) {
  return (
    <>
      {ownDevice && <AgreementAsk />}
      {ownDevice && <OwnerRows />}
      <LegalAsk />
    </>
  );
}
