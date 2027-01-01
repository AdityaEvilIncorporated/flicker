import { useServer } from '@flicker/dock-sdk/ui';
import { LinkRow, LIST } from '../base/parts';

/** On the owner's Home until the details are there. Everything else goes on working meanwhile. */
export function LegalAsk() {
  const { data } = useServer<{ legal: object | null }>('/api/legal');
  if (data?.legal !== null) return null;
  return (
    <ul aria-label="To complete" className={LIST}>
      <LinkRow
        href="#/settings/legal"
        title="Add your legal details"
        note="Name and address, GST and FSSAI numbers"
      />
    </ul>
  );
}
