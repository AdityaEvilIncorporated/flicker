import {
  cleanNumber,
  isFssai,
  looksLikeGstin,
  type LegalDetails,
} from '@flicker/station/legal/check';
import { Field, TextArea } from '@flicker/ui';

export interface LegalDraft {
  readonly legalName: string;
  readonly address: string;
  readonly gstin: string;
  readonly fssai: string;
}

export const draftOf = (details: LegalDetails | null): LegalDraft => ({
  legalName: details?.legalName ?? '',
  address: details?.address ?? '',
  gstin: details?.gstin ?? '',
  fssai: details?.fssai ?? '',
});

/** Both may stay empty. Otherwise only the length counts. */
const gstinProblem = (d: LegalDraft) => {
  const gstin = cleanNumber(d.gstin);
  return gstin === '' || looksLikeGstin(gstin) ? undefined : 'A GSTIN has 15 letters and numbers.';
};
const fssaiProblem = (d: LegalDraft) => {
  const fssai = cleanNumber(d.fssai);
  return fssai === '' || isFssai(fssai) ? undefined : 'An FSSAI number has 14 digits.';
};

/** As the server reads it: on one line, with at least one letter or number. */
const addressProblem = (d: LegalDraft) => {
  const address = d.address.trim();
  if (!address) return undefined;
  if (!/[\p{L}\p{N}]/u.test(address)) return 'Write the address in words and numbers.';
  return address.replace(/[\s,]*[\r\n]+[\s,]*/g, ', ').length > 400
    ? 'This address is too long. Shorten it a little.'
    : undefined;
};

/** What to send, or undefined while something is missing or not right. */
export function detailsOf(d: LegalDraft): LegalDetails | undefined {
  const legalName = d.legalName.trim();
  const address = d.address.trim();
  if (!legalName || !address) return undefined;
  if (addressProblem(d) || gstinProblem(d) || fssaiProblem(d)) return undefined;
  return {
    legalName,
    address,
    gstin: cleanNumber(d.gstin) || null,
    fssai: cleanNumber(d.fssai) || null,
  };
}

/** The questions, the same at sign-up and later. `tried` shows what is wrong with a number. */
export function LegalFields({
  value,
  onChange,
  tried,
}: {
  value: LegalDraft;
  onChange: (next: LegalDraft) => void;
  tried: boolean;
}) {
  const set = (part: Partial<LegalDraft>) => onChange({ ...value, ...part });
  return (
    <>
      <Field
        label="Legal name"
        hint="Your own name, or your company's"
        required
        maxLength={200}
        value={value.legalName}
        onChange={(e) => set({ legalName: e.target.value })}
      />
      <TextArea
        label="Address of the restaurant"
        required
        maxLength={400}
        autoComplete="street-address"
        value={value.address}
        onChange={(e) => set({ address: e.target.value })}
      />
      {tried && addressProblem(value) && (
        <p role="alert" className="text-label">
          {addressProblem(value)}
        </p>
      )}
      <Field
        label="GSTIN"
        hint="Without it your bills never add GST."
        placeholder="No GST number? Skip it"
        maxLength={24}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        value={value.gstin}
        error={tried ? gstinProblem(value) : undefined}
        onChange={(e) => set({ gstin: e.target.value })}
      />
      <Field
        label="FSSAI number"
        placeholder="Not there yet? Add it later"
        maxLength={24}
        inputMode="numeric"
        autoComplete="off"
        value={value.fssai}
        error={tried ? fssaiProblem(value) : undefined}
        onChange={(e) => set({ fssai: e.target.value })}
      />
      {tried && (!value.legalName.trim() || !value.address.trim()) && (
        <p role="alert" className="text-label">
          Fill in the legal name and the address.
        </p>
      )}
    </>
  );
}
