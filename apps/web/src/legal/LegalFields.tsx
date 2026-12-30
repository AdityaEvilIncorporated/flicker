import { cleanNumber, isFssai, isGstin, type LegalDetails } from '@flicker/station/legal/check';
import { cx, Field, TextArea } from '@flicker/ui';

export interface LegalDraft {
  readonly legalName: string;
  readonly address: string;
  /** Undefined until the owner has said which it is. */
  readonly registered: boolean | undefined;
  readonly gstin: string;
  readonly fssai: string;
}

export const draftOf = (details: LegalDetails | null): LegalDraft => ({
  legalName: details?.legalName ?? '',
  address: details?.address ?? '',
  registered: details ? details.gstin !== null : undefined,
  gstin: details?.gstin ?? '',
  fssai: details?.fssai ?? '',
});

const gstinProblem = (d: LegalDraft) => {
  const gstin = cleanNumber(d.gstin);
  if (d.registered !== true || isGstin(gstin)) return undefined;
  return gstin.length === 15
    ? 'Check this GSTIN. A letter or number in it is not right.'
    : 'A GSTIN has 15 letters and numbers.';
};
const fssaiProblem = (d: LegalDraft) =>
  isFssai(cleanNumber(d.fssai)) ? undefined : 'An FSSAI number has 14 digits.';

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
  if (!legalName || !address || d.registered === undefined) return undefined;
  if (addressProblem(d) || gstinProblem(d) || fssaiProblem(d)) return undefined;
  return {
    legalName,
    address,
    gstin: d.registered ? cleanNumber(d.gstin) : null,
    fssai: cleanNumber(d.fssai),
  };
}

/** The four questions, the same at sign-up and later. `tried` shows what is wrong with a number. */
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
        hint="The owner's or company's name, as on your FSSAI licence"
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
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-label">GST</legend>
        <div className="grid grid-cols-2 gap-2">
          {[
            { registered: true, words: 'Registered' },
            { registered: false, words: 'Not registered' },
          ].map(({ registered, words }) => (
            <label
              key={words}
              className={cx(
                'flex min-h-touch cursor-pointer items-center gap-2 rounded-md border bg-surface-bright px-3 text-label-lg',
                value.registered === registered ? 'border-primary' : 'border-outline-variant',
              )}
            >
              <input
                type="radio"
                name="gst"
                required
                className="size-5 shrink-0 accent-primary"
                checked={value.registered === registered}
                onChange={() => set({ registered })}
              />
              {words}
            </label>
          ))}
        </div>
      </fieldset>
      {value.registered === true && (
        <Field
          label="GSTIN"
          required
          maxLength={24}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          value={value.gstin}
          error={tried ? gstinProblem(value) : undefined}
          onChange={(e) => set({ gstin: e.target.value })}
        />
      )}
      <Field
        label="FSSAI number"
        hint="14 digits, on your licence or registration"
        required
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
