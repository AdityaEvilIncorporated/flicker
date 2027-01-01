import { GuestPicker, readRupees, rupees, wholeNumber } from '@flicker/dock-sdk/counter';
import { leaveTo, useOnline, useServer } from '@flicker/dock-sdk/ui';
import { Button, Field, PageHeader, Select, TextArea } from '@flicker/ui';
import { X } from 'lucide-react';
import { useId, useState } from 'react';
import { totalsOf, type QuoteLine, type Tax } from '../rules';
import { Hint, NeedsInternet, NOTE, PAGE, Pick, post, Problem, useWork, Waiting } from './common';
import {
  eventHref,
  EVENTS,
  PATH,
  taxText,
  titleOf,
  type EventView,
  type ListedEvent,
} from './model';
import { SumsOf } from './Quote';
import { minuteText } from './words';

const TAX_HINTS: Readonly<Record<Tax, string>> = {
  no_gstin: 'No GST is added, because the restaurant has given no GST number.',
  composition: 'No GST is added, because the restaurant is under the composition scheme.',
  regular: 'Ask your accountant which rate fits catering outside the restaurant.',
  unknown:
    'Under the composition scheme, choose No GST. Otherwise ask your accountant which rate fits catering outside the restaurant.',
};

interface Form {
  readonly today: string;
  readonly dishes: readonly { readonly name: string; readonly unitPaise: number | null }[];
  readonly terms: string | null;
  readonly tax: Tax;
  readonly taxClasses: readonly string[];
  readonly taxClass: string | null;
}

/** A new quote, or the next version of one. */
export function Editor({ eventId, firstDay }: { eventId: string | undefined; firstDay: string }) {
  const { data: form, error, reload } = useServer<Form>(`${PATH}/form`);
  return (
    <div className={PAGE}>
      <PageHeader
        title={eventId === undefined ? 'New quote' : 'Change quote'}
        back={eventId === undefined ? EVENTS : eventHref(eventId)}
      />
      <NeedsInternet />
      {form === undefined ? (
        <Waiting error={error} reload={reload} />
      ) : eventId === undefined ? (
        <Fields form={form} event={undefined} firstDay={firstDay} />
      ) : (
        <Change form={form} eventId={eventId} />
      )}
    </div>
  );
}

function Change({ form, eventId }: { form: Form; eventId: string }) {
  const { data, error, reload } = useServer<{ event: EventView }>(`${PATH}/events/${eventId}`);
  if (data === undefined) return <Waiting error={error} reload={reload} />;
  return <Fields form={form} event={data.event} firstDay="" />;
}

interface Typed {
  readonly key: string;
  readonly name: string;
  readonly note: string;
  readonly price: string;
  /** Empty: one for every guest. */
  readonly count: string;
  readonly each: boolean;
}
const typed = (line?: QuoteLine): Typed => ({
  key: crypto.randomUUID(),
  name: line?.name ?? '',
  note: line?.note ?? '',
  price: line?.unitPaise == null ? '' : String(line.unitPaise / 100),
  count: line?.count == null ? '' : String(line.count),
  each: line?.count == null,
});
/** Undefined while something in it is missing or is no number. */
function lineOf(one: Typed): QuoteLine | undefined {
  const unitPaise = one.price.trim() === '' ? null : readRupees(one.price);
  const count = one.each ? null : wholeNumber(one.count, 1, 100_000);
  if (one.name.trim() === '' || unitPaise === undefined || count === undefined) return undefined;
  return { name: one.name.trim(), note: one.note.trim() || null, count, unitPaise };
}
const isBlank = (one: Typed) => [one.name, one.note, one.price, one.count].every((x) => !x.trim());

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
function minuteOf(text: string): number | undefined {
  const [, hour, minute] = /^(\d\d):(\d\d)/.exec(text) ?? [];
  return hour === undefined ? undefined : Number(hour) * 60 + Number(minute);
}

function Fields({
  form,
  event,
  firstDay,
}: {
  form: Form;
  event: EventView | undefined;
  firstDay: string;
}) {
  const online = useOnline();
  const newest = event?.versions.at(-1);
  const isDraft = newest !== undefined && newest.sentAt === null;
  const [ids] = useState(() => ({
    event: crypto.randomUUID(),
    version: isDraft ? newest.id : crypto.randomUUID(),
  }));
  const [customer, setCustomer] = useState<{ id: string; name: string | null } | undefined>(
    event?.customer,
  );
  const [title, setTitle] = useState(newest?.title ?? '');
  const [day, setDay] = useState(newest?.day ?? firstDay);
  const [time, setTime] = useState(newest === undefined ? '' : clock(newest.minute));
  const [place, setPlace] = useState(newest?.place ?? '');
  const [guests, setGuests] = useState(newest === undefined ? '' : String(newest.guests));
  const [lines, setLines] = useState(() => newest?.lines.map(typed) ?? [typed()]);
  const [taxClass, setTaxClass] = useState(
    newest !== undefined && form.taxClasses.includes(newest.taxClass)
      ? newest.taxClass
      : (form.taxClass ?? ''),
  );
  const [validUntil, setValidUntil] = useState(newest?.validUntil ?? '');
  const [terms, setTerms] = useState(
    newest === undefined ? (form.terms ?? '') : (newest.terms ?? ''),
  );
  const { run, busy, problem } = useWork();

  const count = wholeNumber(guests, 1, 100_000);
  const minute = minuteOf(time);
  const read = lines.filter((one) => !isBlank(one)).map(lineOf);
  const whole = read.every((one) => one !== undefined) ? read : undefined;
  const totals =
    whole === undefined || whole.length === 0 || count === undefined || taxClass === ''
      ? undefined
      : totalsOf(whole, count, taxClass);
  const missing = [
    customer === undefined && 'the customer',
    title.trim() === '' && 'what it is',
    day === '' && 'the day',
    minute === undefined && 'the time',
    place.trim() === '' && 'the place',
    count === undefined && 'how many guests',
    !totals?.totalPaise && 'dishes with a price',
    taxClass === '' && 'GST',
    validUntil === '' && 'until when it holds',
  ].filter((one) => one !== false);

  const save = () =>
    void run(async () => {
      const content = {
        ...{ title: title.trim(), day, minute, place: place.trim(), guests: count, lines: whole },
        ...{ terms: terms.trim() || null, validUntil, taxClass },
      };
      const { event: saved } = await (event === undefined || newest === undefined
        ? post<{ event: EventView }>('/events', {
            ...{ id: ids.event, versionId: ids.version, customerId: customer?.id, ...content },
          })
        : post<{ event: EventView }>(`/events/${event.id}/versions`, {
            ...{ id: ids.version, seen: { number: newest.number, revision: newest.revision } },
            ...content,
          }));
      leaveTo(eventHref(saved.id));
    });
  const change = (key: string, more: Partial<Typed>) =>
    setLines((all) => all.map((one) => (one.key === key ? { ...one, ...more } : one)));

  if (customer === undefined) {
    return (
      <section aria-labelledby="who" className="flex flex-col gap-3">
        <h2 id="who" className="text-title">
          Who is it for?
        </h2>
        <GuestPicker onPick={setCustomer} />
      </section>
    );
  }
  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (missing.length === 0) save();
      }}
    >
      {newest !== undefined && !isDraft && (
        <p className={NOTE}>
          Version {newest.number} was sent and stays as it is. This becomes version{' '}
          {newest.number + 1}, which the customer has to agree to.
        </p>
      )}
      <section aria-label="The event" className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 break-words">
            For <strong>{customer.name ?? 'a customer without a name'}</strong>
          </p>
          {event === undefined && (
            <Button look="quiet" onClick={() => setCustomer(undefined)}>
              Somebody else
            </Button>
          )}
        </div>
        <Field
          label="What is it?"
          placeholder="Wedding lunch"
          maxLength={120}
          autoComplete="off"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="Day"
            type="date"
            min={form.today}
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
          <Field
            label="Food is served at"
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </div>
        {/^20\d\d-/.test(day) && <SameDay key={day} day={day} without={event?.id} />}
        <TextArea
          label="Place"
          rows={2}
          maxLength={500}
          value={place}
          onChange={(e) => setPlace(e.target.value)}
        />
        <Field
          label="Guests"
          inputMode="numeric"
          autoComplete="off"
          value={guests}
          onChange={(e) => setGuests(e.target.value)}
        />
      </section>

      <section aria-labelledby="dishes" className="flex flex-col gap-3">
        <h2 id="dishes" className="text-title">
          Dishes and services
        </h2>
        <Hint>Without a price it is shown as included, such as a dish of a full meal.</Hint>
        {lines.map((one, i) => (
          <LineFields
            key={one.key}
            line={one}
            number={i + 1}
            dishes={form.dishes}
            isOnly={lines.length === 1}
            onChange={(more) => change(one.key, more)}
            onRemove={() => setLines((all) => all.filter((other) => other.key !== one.key))}
          />
        ))}
        {lines.length < 100 && (
          <Button look="secondary" onClick={() => setLines((all) => [...all, typed()])}>
            Add another
          </Button>
        )}
      </section>

      <section aria-label="Tax and terms" className="flex flex-col gap-4">
        {form.taxClasses.length > 1 && (
          <Select
            label="GST"
            value={taxClass}
            options={[
              ...(taxClass === '' ? [{ value: '', label: 'Choose' }] : []),
              ...form.taxClasses.map((value) => ({ value, label: taxText(value) })),
            ]}
            onChange={setTaxClass}
          />
        )}
        <Hint>{TAX_HINTS[form.tax]}</Hint>
        <Field
          label="Last day to agree"
          type="date"
          min={form.today}
          value={validUntil}
          onChange={(e) => setValidUntil(e.target.value)}
        />
        <TextArea
          label="Terms"
          hint="Such as how much is paid in advance, and until when it can be cancelled. Kept for the next quote."
          rows={4}
          maxLength={4000}
          value={terms}
          onChange={(e) => setTerms(e.target.value)}
        />
      </section>

      {totals !== undefined && (
        <section aria-label="Sum" className="panel">
          <SumsOf sums={{ ...totals, taxClass }} />
        </section>
      )}
      <Problem text={problem} />
      {missing.length > 0 && <Hint>Still missing: {missing.join(', ')}.</Hint>}
      <div className="footbar">
        <Button type="submit" busy={busy} disabled={!online || missing.length > 0}>
          {totals === undefined ? 'Save quote' : `Save quote, ${rupees(totals.totalPaise)}`}
        </Button>
      </div>
    </form>
  );
}

function LineFields({
  line,
  number,
  dishes,
  isOnly,
  onChange,
  onRemove,
}: {
  line: Typed;
  number: number;
  dishes: Form['dishes'];
  isOnly: boolean;
  onChange: (more: Partial<Typed>) => void;
  onRemove: () => void;
}) {
  const list = useId();
  const known = dishes.find((one) => one.name.toLowerCase() === line.name.trim().toLowerCase());
  const isWrong = line.price.trim() !== '' && readRupees(line.price) === undefined;
  return (
    <fieldset className="panel flex flex-col gap-3 p-4">
      <legend className="sr-only">Line {number}</legend>
      <div className="flex items-end gap-2">
        <Field
          className="min-w-0 grow"
          label="Dish or service"
          list={list}
          maxLength={120}
          autoComplete="off"
          value={line.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        {!isOnly && (
          <button
            type="button"
            aria-label={`Remove line ${number}`}
            onClick={onRemove}
            className="grid size-touch shrink-0 place-items-center rounded"
          >
            <X aria-hidden className="size-5" />
          </button>
        )}
      </div>
      {dishes.length > 0 && (
        <datalist id={list}>
          {dishes.map((one, i) => (
            <option key={i} value={one.name} />
          ))}
        </datalist>
      )}
      <Pick
        label="How many"
        value={line.each ? 'each' : 'number'}
        options={[
          { value: 'each', label: 'One for each guest' },
          { value: 'number', label: 'A number' },
        ]}
        onChange={(value) => onChange({ each: value === 'each' })}
      />
      <div className="grid grid-cols-2 items-start gap-3">
        {!line.each && (
          <Field
            label="Number"
            inputMode="numeric"
            autoComplete="off"
            value={line.count}
            onChange={(e) => onChange({ count: e.target.value })}
          />
        )}
        <Field
          label={line.each ? 'Price for a guest' : 'Price for one'}
          prefix="₹"
          inputMode="decimal"
          autoComplete="off"
          {...(known?.unitPaise == null ? {} : { hint: `${rupees(known.unitPaise)} on the menu` })}
          error={isWrong ? 'Not an amount' : undefined}
          value={line.price}
          onChange={(e) => onChange({ price: e.target.value })}
        />
      </div>
      <Field
        label="Note"
        placeholder="No onion for 10"
        maxLength={200}
        autoComplete="off"
        value={line.note}
        onChange={(e) => onChange({ note: e.target.value })}
      />
    </fieldset>
  );
}

/** Said while the day is chosen, not after everything is typed. */
function SameDay({ day, without }: { day: string; without: string | undefined }) {
  const { data } = useServer<{ events: ListedEvent[] }>(`${PATH}/day?day=${day}`);
  const others = data?.events.filter((one) => one.id !== without) ?? [];
  if (others.length === 0) return null;
  return (
    <p role="status" className={NOTE}>
      Also on this day:{' '}
      {others.map((one) => `${titleOf(one)} at ${minuteText(one.minute)}`).join(', ')}.
    </p>
  );
}
