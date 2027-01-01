import { Field, TextArea } from '@flicker/ui';
import { Panel } from '../parts';
import type { RequestPage } from '../types';

export interface AgreementDraft {
  readonly legalName: string;
  readonly address: string;
  readonly gstin: string;
  readonly fssai: string;
  readonly signatory: string;
  readonly notes: string;
}

export const startAgreement = ({ legal, contactName }: RequestPage): AgreementDraft => ({
  legalName: legal?.legalName ?? '',
  address: legal?.address ?? '',
  gstin: legal?.gstin ?? '',
  fssai: legal?.fssai ?? '',
  signatory: contactName,
  notes: '',
});

const plain = (typed: string) => typed.replace(/[\s-]/g, '').toUpperCase();
/** Empty is fine. Otherwise only the length counts. */
const gstinProblem = ({ gstin }: AgreementDraft) =>
  /^([0-9A-Z]{15})?$/.test(plain(gstin)) ? undefined : 'A GSTIN has 15 letters and numbers.';
const fssaiProblem = ({ fssai }: AgreementDraft) =>
  /^([0-9]{14})?$/.test(plain(fssai)) ? undefined : 'An FSSAI number has 14 digits.';

/** What to send, or undefined while something is missing. */
export function agreementOf(draft: AgreementDraft) {
  const [legalName, address, signatory] = [draft.legalName, draft.address, draft.signatory].map(
    (text) => text.trim(),
  );
  if (!legalName || !address || !signatory) return undefined;
  if (gstinProblem(draft) || fssaiProblem(draft)) return undefined;
  return {
    legalName,
    address,
    signatory,
    gstin: plain(draft.gstin) || null,
    fssai: plain(draft.fssai) || null,
    notes: draft.notes.trim() || null,
  };
}

/** Filled in while approving, so that the owner only has to read it and agree. */
export function AgreementForm({
  draft,
  onChange,
}: {
  draft: AgreementDraft;
  onChange: (next: AgreementDraft) => void;
}) {
  const set = (part: Partial<AgreementDraft>) => onChange({ ...draft, ...part });
  return (
    <Panel title="Agreement">
      <div className="flex flex-col gap-4">
        <p className="text-on-surface-variant">
          The owner reads this at their next sign-in and agrees to it with the price and the terms.
        </p>
        <Field
          label="Legal name"
          required
          maxLength={200}
          value={draft.legalName}
          onChange={(e) => set({ legalName: e.target.value })}
        />
        <TextArea
          label="Address of the restaurant"
          required
          maxLength={400}
          value={draft.address}
          onChange={(e) => set({ address: e.target.value })}
        />
        <Field
          label="Who agrees for the restaurant"
          required
          maxLength={120}
          value={draft.signatory}
          onChange={(e) => set({ signatory: e.target.value })}
        />
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Field
            label="GSTIN"
            placeholder="No GST number? Skip it"
            maxLength={24}
            autoComplete="off"
            value={draft.gstin}
            error={gstinProblem(draft)}
            onChange={(e) => set({ gstin: e.target.value })}
          />
          <Field
            label="FSSAI number"
            placeholder="Not there yet? Skip it"
            maxLength={24}
            autoComplete="off"
            value={draft.fssai}
            error={fssaiProblem(draft)}
            onChange={(e) => set({ fssai: e.target.value })}
          />
        </div>
        <TextArea
          label="Agreed with this restaurant only"
          placeholder="For example a discount, a start date or who brings the printer"
          maxLength={2000}
          value={draft.notes}
          onChange={(e) => set({ notes: e.target.value })}
        />
      </div>
    </Panel>
  );
}
