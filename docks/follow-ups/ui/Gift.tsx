import { readRupees, wholeNumber } from '@flicker/dock-sdk/counter';
import { Field, Select } from '@flicker/ui';
import { FIRST_GIFT } from '../rules';
import type { GiftTerms, SentGift } from '../gift';
import { addDays, giftWords } from '../gift';

/** What a guest gets with a message. Typed in here, and read by `readGift`. */

const KINDS = [
  { value: 'percent', label: 'Percent off the bill' },
  { value: 'amount', label: 'Rupees off the bill' },
  { value: 'dish', label: 'A free dish' },
] as const;
const NONE = { value: 'none', label: 'No gift' } as const;
export interface GiftForm {
  readonly what: 'none' | (typeof KINDS)[number]['value'];
  readonly percent: string;
  readonly most: string;
  readonly rupees: string;
  readonly dish: string;
  readonly least: string;
  readonly days: string;
}
const money = (paise: number | null) => (paise === null ? '' : String(paise / 100));

export const giftForm = (gift: GiftTerms | null): GiftForm => ({
  what: gift?.what ?? 'none',
  percent: String(gift?.what === 'percent' ? gift.percent : FIRST_GIFT.percent),
  most: money(gift?.what === 'percent' ? gift.mostPaise : null),
  rupees: gift === null || gift.what === 'percent' ? '' : money(gift.paise),
  dish: gift?.what === 'dish' ? gift.dish : '',
  least: money(gift?.minSpendPaise ?? null),
  days: String(gift?.days ?? FIRST_GIFT.days),
});

/** Whole rupees. Empty is none, and undefined is a mistake. */
function rupeesOf(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const paise = readRupees(text);
  return paise !== undefined && paise > 0 && paise % 100 === 0 ? paise : undefined;
}

/** Null: none. Undefined: something is missing or wrong. */
export function readGift(form: GiftForm): GiftTerms | null | undefined {
  if (form.what === 'none') return null;
  const [minSpendPaise, days] = [rupeesOf(form.least), wholeNumber(form.days, 1, 90)];
  if (minSpendPaise === undefined || days === undefined) return undefined;
  const terms = { minSpendPaise, days };
  if (form.what === 'percent') {
    const [percent, mostPaise] = [wholeNumber(form.percent, 1, 100), rupeesOf(form.most)];
    if (percent === undefined || mostPaise === undefined) return undefined;
    return { what: 'percent', percent, mostPaise, ...terms };
  }
  const paise = rupeesOf(form.rupees);
  if (paise === undefined || paise === null) return undefined;
  if (form.what === 'amount') return { what: 'amount', paise, ...terms };
  const dish = form.dish.trim();
  return dish === '' ? undefined : { what: 'dish', dish, paise, ...terms };
}

/** As a guest would read it today, with a made-up code. */
export const sampleGift = (gift: GiftTerms): SentGift => ({
  words: giftWords(gift),
  code: 'KQ7M3P',
  // The day in India.
  lastDay: addDays(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10), gift.days),
});

export function GiftFields({
  form,
  onChange,
  disabled,
  mayBeNone,
}: {
  form: GiftForm;
  onChange: (form: GiftForm) => void;
  disabled: boolean;
  mayBeNone: boolean;
}) {
  const set = (changes: Partial<GiftForm>) => onChange({ ...form, ...changes });
  const bad = (text: string) =>
    rupeesOf(text) === undefined ? 'Type whole rupees, or nothing.' : undefined;
  const common = { autoComplete: 'off', disabled } as const;
  return (
    <>
      <Select
        label="Gift"
        value={form.what}
        options={mayBeNone ? [NONE, ...KINDS] : KINDS}
        disabled={disabled}
        onChange={(what) => set({ what })}
      />
      {form.what === 'percent' && (
        <div className="grid grid-cols-2 items-start gap-3">
          <Field
            {...common}
            label="Percent"
            prefix="%"
            inputMode="numeric"
            maxLength={3}
            value={form.percent}
            error={wholeNumber(form.percent, 1, 100) === undefined ? 'From 1 to 100.' : undefined}
            onChange={(e) => set({ percent: e.target.value })}
          />
          <Field
            {...common}
            label="At most (optional)"
            prefix="₹"
            inputMode="numeric"
            maxLength={8}
            value={form.most}
            error={bad(form.most)}
            onChange={(e) => set({ most: e.target.value })}
          />
        </div>
      )}
      {form.what === 'dish' && (
        <Field
          {...common}
          label="Dish"
          maxLength={50}
          value={form.dish}
          hint="Staff add it to the bill, and its price comes off."
          onChange={(e) => set({ dish: e.target.value })}
        />
      )}
      {(form.what === 'dish' || form.what === 'amount') && (
        <Field
          {...common}
          label={form.what === 'dish' ? 'Its price' : 'Rupees off'}
          prefix="₹"
          inputMode="numeric"
          maxLength={8}
          value={form.rupees}
          error={bad(form.rupees)}
          onChange={(e) => set({ rupees: e.target.value })}
        />
      )}
      {form.what !== 'none' && (
        <div className="grid grid-cols-2 items-start gap-3">
          <Field
            {...common}
            label="Days to use it"
            inputMode="numeric"
            maxLength={2}
            value={form.days}
            error={wholeNumber(form.days, 1, 90) === undefined ? 'From 1 to 90.' : undefined}
            onChange={(e) => set({ days: e.target.value })}
          />
          <Field
            {...common}
            label="Bill from (optional)"
            prefix="₹"
            inputMode="numeric"
            maxLength={8}
            value={form.least}
            error={bad(form.least)}
            onChange={(e) => set({ least: e.target.value })}
          />
        </div>
      )}
    </>
  );
}
