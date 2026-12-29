import { Button, Empty, Field } from '@flicker/ui';
import { Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { Stepper, TypedForm } from '../staff/sheets';
import { CARD, FOOT, Header, Pills, Problem, ROW } from '../staff/common';
import { priceTag, Total, useFind, usePick, type PageProps } from '../staff/Pad';
import { useCaller } from '../staff/PhoneOrder';
import { useSend } from '../staff/send';
import { PREORDERS_HREF } from './model';

/** How long before the pickup time staff are reminded to send it to the kitchen. */
const REMIND_MS = 30 * 60_000;

/** The date and time fields start at the next full hour, at least two hours away. */
function soon(): { date: string; time: string } {
  const at = new Date(Math.ceil((Date.now() + 2 * 3_600_000) / 3_600_000) * 3_600_000);
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`,
    time: `${two(at.getHours())}:00`,
  };
}

/** An order for later. It waits on the pre-orders list until staff send it to the kitchen. */
export function NewPreorder(props: PageProps) {
  const { cart, lines, can, menuOn } = props;
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [start] = useState(soon);
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const [picking, setPicking] = useState(false);
  const [looking, setLooking] = useState(false);
  const [late, setLate] = useState(false);
  const usesList = can('customers.use');
  const { caller, failed, listOff } = useCaller(usesList, phone, name);
  const { busy, sendOrder, problem } = useSend(props);
  const collect = cart.cart.channel !== 'dine_in';
  const blocked =
    listOff || // A held order is not kept on the device, so there is nothing to save offline.
    lines.length === 0 ||
    lines.some((l) => l.paise === undefined) ||
    date === '' ||
    time === '';

  async function save() {
    // The fields give the time on this device's clock.
    const at = new Date(`${date}T${time}`);
    const gone = at.getTime() < Date.now();
    setLate(gone);
    if (gone) return;
    setLooking(true);
    let customerId: string | null;
    try {
      customerId = await caller();
    } catch (error) {
      failed(error, 'pre-order');
      return;
    } finally {
      setLooking(false);
    }
    await sendOrder({
      draft: true,
      preorder: true,
      channel: collect ? 'parcel' : 'dine_in',
      remindAt: new Date(Math.max(Date.now(), at.getTime() - REMIND_MS)).toISOString(),
      phone: { customerId, pickupAt: at.toISOString(), pickup: `${date}T${time}` },
    });
  }

  if (picking) return <Picker {...props} onDone={() => setPicking(false)} />;

  return (
    <>
      <Header back={PREORDERS_HREF} title="New pre-order" />
      <div className="flex flex-col gap-3">
        {usesList && (
          <>
            <Field
              label="Customer"
              autoComplete="off"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Field
              label="Mobile"
              type="tel"
              inputMode="tel"
              autoComplete="off"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <Field label="Time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
        <Pills
          label="Where"
          value={collect ? 'parcel' : 'dine_in'}
          options={[
            ['parcel', 'Collect'],
            ['dine_in', 'Eat here'],
          ]}
          onChange={(v) => cart.setChannel(v)}
        />
      </div>
      <ul aria-label="Order" className={CARD}>
        {lines.map((l) => (
          <li key={l.line.lineId} className={ROW}>
            <span className="min-w-0 grow break-words">{l.name}</span>
            {l.line.amount.unit === 'piece' ? (
              <Stepper
                count={l.line.amount.count}
                name={l.name}
                onChange={(n) => cart.setCount(l.line.lineId, n)}
              />
            ) : (
              <Button look="quiet" onClick={() => cart.remove(l.line.lineId)}>
                {l.line.amount.grams} g · Remove
              </Button>
            )}
          </li>
        ))}
        <li>
          <Button
            look="quiet"
            icon={<Plus aria-hidden className="size-5" />}
            onClick={() => setPicking(true)}
          >
            Add item
          </Button>
        </li>
      </ul>
      {lines.length > 0 && <Total lines={lines} />}
      {!menuOn && lines.length === 0 && (
        <p className="text-on-surface-variant">Type each item and its price.</p>
      )}
      <div className={FOOT}>
        <Problem
          text={
            listOff
              ? 'No internet, so a pre-order cannot be saved.'
              : late
                ? 'Pick a time that is still to come.'
                : problem
          }
        />
        <Button block busy={busy || looking} disabled={blocked} onClick={() => void save()}>
          Save pre-order
        </Button>
      </div>
    </>
  );
}

function Picker(props: PageProps & { onDone: () => void }) {
  const { cart, categories, menuOn, onDone } = props;
  const find = useFind(categories);
  const { pick, sheet } = usePick(cart);
  return (
    <>
      <Header title="Add item" action={<Button onClick={onDone}>Done</Button>} />
      {!menuOn ? (
        <TypedForm
          onAdd={(line) => {
            cart.add(line);
            onDone();
          }}
        />
      ) : (
        <>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-on-surface-variant"
            />
            <input
              type="search"
              aria-label="Find an item"
              placeholder="Find an item"
              value={find.text}
              onChange={(e) => find.setText(e.target.value)}
              className="h-touch w-full rounded-md border border-outline bg-surface-bright pr-3 pl-10 text-body-lg"
            />
          </div>
          {find.found.length === 0 ? (
            <Empty title="No items">Check the menu and its hours.</Empty>
          ) : (
            <ul aria-label="Items" className={CARD}>
              {find.found.map((item) => (
                <li key={item.itemId} className={ROW}>
                  <span className="min-w-0 grow">
                    <span className="block text-body-lg">{item.name}</span>
                    <span className="block text-on-surface-variant">{priceTag(item)}</span>
                  </span>
                  {item.soldOut ? (
                    <span className="text-label">Sold out</span>
                  ) : (
                    <Button
                      look="secondary"
                      aria-label={`Add ${item.name}`}
                      onClick={() => pick(item)}
                    >
                      Add
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {sheet}
    </>
  );
}
