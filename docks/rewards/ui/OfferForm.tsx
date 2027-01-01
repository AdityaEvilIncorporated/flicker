import { callServer, useOnline } from '@flicker/dock-sdk/ui';
import { CARD, Hint, Problem, readRupees, useWork, wholeNumber } from '@flicker/dock-sdk/counter';
import { Button, Field, PageHeader, Select, Toggle, useToast } from '@flicker/ui';
import { useState } from 'react';
import { Limit } from './Limit';
import { OFFERS, PATH, type ShownOffer } from './model';
import { REASONS } from './reasons';
import { WEEK } from './words';

export const KINDS = {
  automatic: {
    title: 'For the bill',
    hint: 'Staff see it on each bill that it fits.',
    example: 'Lunch for regulars',
  },
  coupon: {
    title: 'Coupon code',
    hint: 'The guest says a code.',
    example: 'Welcome coupon',
  },
  happy_hour: {
    title: 'Happy hour',
    hint: 'For what is ordered in some hours.',
    example: 'Happy hour',
  },
} as const;
export type Kind = keyof typeof KINDS;

const OFF = [
  { value: 'percent', label: 'Percent' },
  { value: 'amount', label: 'Rupees' },
] as const;

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
function readClock(text: string): number | undefined {
  const found = /^(\d\d):(\d\d)/.exec(text);
  return found ? Number(found[1]) * 60 + Number(found[2]) : undefined;
}
const money = (paise: number | null | undefined, other: string) =>
  paise === null || paise === undefined ? other : String(paise / 100);

/** One offer, all of it on one page. Its kind and its code stay as they were made. */
export function OfferForm({
  kind,
  offer,
  canChange,
}: {
  kind: Kind;
  offer?: ShownOffer;
  canChange: boolean;
}) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [offerId] = useState(() => offer?.offerId ?? crypto.randomUUID());
  const [id, setId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  const [form, setForm] = useState({
    active: offer?.active ?? true,
    name: offer?.name ?? '',
    code: offer?.code ?? '',
    off: offer?.discount.type ?? ('percent' as 'percent' | 'amount'),
    value: offer
      ? offer.discount.type === 'percent'
        ? String(offer.discount.value)
        : String(offer.discount.value / 100)
      : '',
    hasMost: typeof offer?.mostPaise === 'number',
    most: money(offer?.mostPaise, '100'),
    hasSpend: typeof offer?.minSpendPaise === 'number',
    spend: money(offer?.minSpendPaise, '500'),
    hasDays: offer ? offer.firstDay !== null || offer.lastDay !== null : false,
    firstDay: offer?.firstDay ?? '',
    lastDay: offer?.lastDay ?? '',
    hasTotal: typeof offer?.totalLimit === 'number',
    total: String(offer?.totalLimit ?? 100),
    hasGuest: offer ? offer.guestLimit !== null : kind === 'coupon',
    guest: String(offer?.guestLimit ?? 1),
    hasVisits: typeof offer?.everyVisits === 'number',
    visits: String(offer?.everyVisits ?? 10),
    week: offer?.hours?.days ?? [0, 1, 2, 3, 4],
    from: clock(offer?.hours?.fromMinute ?? 15 * 60),
    to: clock(offer?.hours?.toMinute ?? 18 * 60),
  });
  const set = (changes: Partial<typeof form>) => {
    setForm({ ...form, ...changes });
    // Other terms are another change.
    setId(crypto.randomUUID());
  };

  const value = form.off === 'percent' ? wholeNumber(form.value, 1, 100) : readRupees(form.value);
  const amount = (on: boolean, text: string) => (on ? readRupees(text) || undefined : null);
  const mostPaise = form.off === 'percent' ? amount(form.hasMost, form.most) : null;
  const minSpendPaise = amount(form.hasSpend, form.spend);
  const totalLimit = form.hasTotal ? wholeNumber(form.total, 1, 1_000_000) : null;
  const guestLimit = form.hasGuest ? wholeNumber(form.guest, 1, 1_000) : null;
  const everyVisits = form.hasVisits ? wholeNumber(form.visits, 1, 100) : null;
  const firstDay = form.hasDays ? form.firstDay || null : null;
  const lastDay = form.hasDays ? form.lastDay || null : null;
  const daysOk = firstDay === null || lastDay === null || firstDay <= lastDay;
  const fromMinute = readClock(form.from);
  // Until midnight.
  const toMinute = readClock(form.to) || (form.to.startsWith('00:00') ? 1440 : undefined);
  const hoursOk =
    fromMinute !== undefined &&
    toMinute !== undefined &&
    fromMinute < toMinute &&
    form.week.length > 0;
  const codeOk = /^[A-Z0-9]{3,20}$/.test(form.code.replaceAll(/[\s-]/g, '').toUpperCase());
  const ok =
    form.name.trim() !== '' &&
    value !== undefined &&
    value > 0 &&
    ![mostPaise, minSpendPaise, totalLimit, guestLimit, everyVisits].includes(undefined) &&
    daysOk &&
    (kind !== 'happy_hour' || hoursOk) &&
    (kind !== 'coupon' || codeOk);
  const off = !canChange || !online || busy;
  const whole = (bad: boolean) => (bad ? 'Type a whole number.' : undefined);

  const save = () =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/offers/${offerId}`, {
        method: 'POST',
        body: {
          id,
          kind,
          code: kind === 'coupon' ? form.code : null,
          active: form.active,
          name: form.name.trim(),
          discount: { type: form.off, value },
          ...{ mostPaise, minSpendPaise, firstDay, lastDay, totalLimit, guestLimit, everyVisits },
          hours: kind === 'happy_hour' ? { days: form.week, fromMinute, toMinute } : null,
        },
      });
      toast('Saved');
      window.location.hash = OFFERS;
    }, setProblem);

  return (
    <>
      <PageHeader
        back={offer ? OFFERS : `${OFFERS}/new`}
        title={offer?.name ?? KINDS[kind].title}
      />
      <Field
        label="Name"
        placeholder={KINDS[kind].example}
        autoComplete="off"
        maxLength={60}
        value={form.name}
        disabled={off}
        hint={kind === 'coupon' ? 'For your staff.' : 'Guests read it on the page of their points.'}
        onChange={(e) => set({ name: e.target.value })}
      />
      {kind === 'coupon' && (
        <Field
          label="Code"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={24}
          value={form.code}
          disabled={off || offer !== undefined}
          hint={
            offer
              ? 'The code stays. For another one, add a new offer.'
              : 'Letters and digits, 3 to 20.'
          }
          onChange={(e) => set({ code: e.target.value.toUpperCase() })}
        />
      )}
      <div className="grid grid-cols-2 items-start gap-3">
        <Field
          label="Takes off"
          prefix={form.off === 'percent' ? '%' : '₹'}
          inputMode={form.off === 'percent' ? 'numeric' : 'decimal'}
          autoComplete="off"
          maxLength={9}
          value={form.value}
          disabled={off}
          error={form.value !== '' && !value ? 'Check this' : undefined}
          onChange={(e) => set({ value: e.target.value })}
        />
        <Select
          label="In"
          value={form.off}
          options={OFF}
          disabled={off}
          onChange={(next) => set({ off: next, value: '' })}
        />
      </div>
      {kind === 'happy_hour' && (
        <>
          <div role="group" aria-label="Days" className="grid grid-cols-7 gap-1">
            {WEEK.map((day, i) => {
              const on = form.week.includes(i);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  disabled={off}
                  onClick={() =>
                    set({
                      week: on
                        ? form.week.filter((d) => d !== i)
                        : [...form.week, i].sort((a, b) => a - b),
                    })
                  }
                  className={`min-h-touch rounded-md border text-label ${
                    on
                      ? 'border-primary bg-primary-container text-on-primary-container'
                      : 'border-outline bg-surface-bright'
                  }`}
                >
                  {day}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="From"
              type="time"
              value={form.from}
              disabled={off}
              onChange={(e) => set({ from: e.target.value })}
            />
            <Field
              label="Until"
              type="time"
              value={form.to}
              disabled={off}
              onChange={(e) => set({ to: e.target.value })}
            />
          </div>
          {!hoursOk && <Problem text="Choose the days, and an end after the beginning." />}
          <Hint>What was ordered in these hours counts, also when the bill comes later.</Hint>
        </>
      )}
      <div className={CARD}>
        {offer && (
          <div className="px-3">
            <Toggle
              label="Switched on"
              checked={form.active}
              disabled={off}
              onChange={(active) => set({ active })}
            />
          </div>
        )}
        {form.off === 'percent' && (
          <Limit
            label="Not more than an amount"
            on={form.hasMost}
            disabled={off}
            onChange={(hasMost) => set({ hasMost })}
          >
            <Field
              label="Most it takes off"
              prefix="₹"
              inputMode="decimal"
              autoComplete="off"
              maxLength={9}
              value={form.most}
              disabled={off}
              error={mostPaise === undefined ? 'Check the amount' : undefined}
              onChange={(e) => set({ most: e.target.value })}
            />
          </Limit>
        )}
        <Limit
          label="Only from a smallest bill"
          on={form.hasSpend}
          disabled={off}
          onChange={(hasSpend) => set({ hasSpend })}
        >
          <Field
            label="Smallest bill"
            prefix="₹"
            inputMode="decimal"
            autoComplete="off"
            maxLength={9}
            value={form.spend}
            disabled={off}
            error={minSpendPaise === undefined ? 'Check the amount' : undefined}
            onChange={(e) => set({ spend: e.target.value })}
          />
        </Limit>
        <Limit
          label="Only between two days"
          on={form.hasDays}
          disabled={off}
          onChange={(hasDays) => set({ hasDays })}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="First day"
              type="date"
              value={form.firstDay}
              disabled={off}
              onChange={(e) => set({ firstDay: e.target.value })}
            />
            <Field
              label="Last day"
              type="date"
              value={form.lastDay}
              disabled={off}
              onChange={(e) => set({ lastDay: e.target.value })}
            />
          </div>
          {!daysOk && <Problem text="The last day is before the first." />}
        </Limit>
        {kind === 'automatic' && (
          <Limit
            label="After some visits"
            hint="For guests whose bills are noted."
            on={form.hasVisits}
            disabled={off}
            onChange={(hasVisits) => set({ hasVisits })}
          >
            <Field
              label="Once after every so many visits"
              inputMode="numeric"
              autoComplete="off"
              maxLength={3}
              value={form.visits}
              disabled={off}
              error={whole(everyVisits === undefined)}
              onChange={(e) => set({ visits: e.target.value })}
            />
          </Limit>
        )}
        {kind === 'coupon' && (
          <Limit
            label="Limited for each guest"
            hint="Staff then choose the guest first."
            on={form.hasGuest}
            disabled={off}
            onChange={(hasGuest) => set({ hasGuest })}
          >
            <Field
              label="Times for one guest"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              value={form.guest}
              disabled={off}
              error={whole(guestLimit === undefined)}
              onChange={(e) => set({ guest: e.target.value })}
            />
          </Limit>
        )}
        {kind === 'coupon' && (
          <Limit
            label="Limited in all"
            on={form.hasTotal}
            disabled={off}
            onChange={(hasTotal) => set({ hasTotal })}
          >
            <Field
              label="Times in all"
              inputMode="numeric"
              autoComplete="off"
              maxLength={7}
              value={form.total}
              disabled={off}
              error={whole(totalLimit === undefined)}
              onChange={(e) => set({ total: e.target.value })}
            />
          </Limit>
        )}
      </div>
      <Problem text={problem} />
      {canChange && (
        <Button busy={busy} disabled={off || !ok} onClick={save}>
          Save offer
        </Button>
      )}
    </>
  );
}
