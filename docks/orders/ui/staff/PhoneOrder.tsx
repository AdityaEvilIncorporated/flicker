import { callServer, isNoAnswer, useDevice, useOnline } from '@flicker/dock-sdk/ui';
import { Button, Empty, Field, Select, useToast } from '@flicker/ui';
import { useRef, useState } from 'react';
import { ANSWER_MS, CARD, FOOT, Header, Problem, Reason } from './common';
import { itemsText, pieces } from './model';
import { Lines, Total, type PageProps } from './Pad';
import { useSend } from './send';

const PICKUP = [
  { value: '', label: 'No set time' },
  ...[15, 20, 30, 45, 60, 90].map((m) => ({ value: String(m), label: `In ${m} minutes` })),
];

interface Found {
  id: string;
  name: string | null;
}

/**
 * The caller goes on the customer list, and the order keeps only their id. People who may not use
 * the list take the order without a name.
 */
export function PhoneOrder(props: PageProps) {
  const { base, cart, lines, can } = props;
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [pickup, setPickup] = useState('20');
  const [looking, setLooking] = useState(false);
  const { busy, sendOrder, problem } = useSend(props);
  const toast = useToast();
  const newId = useRef<{ for: string; id: string }>(undefined);
  const online = useOnline();
  const device = useDevice();
  // The customer list is only on the server. The order itself can wait on this device.
  const listOff = device !== undefined && !online;
  const limit = device ? { timeoutMs: ANSWER_MS } : {};
  const usesList = can('customers.use');
  const digits = phone.replace(/\D/g, '');
  const blocked = lines.length === 0 || lines.some((l) => l.paise === undefined);

  async function caller(): Promise<string | null> {
    if (!usesList || listOff || (digits === '' && name.trim() === '')) return null;
    if (digits !== '') {
      const { customers } = await callServer<{ customers: Found[] }>('/api/customers/search', {
        method: 'POST',
        body: { text: phone.trim(), limit: 2 },
        ...limit,
      });
      const [only] = customers;
      if (only && customers.length === 1) return only.id;
    }
    const key = `${digits}/${name.trim()}`;
    if (newId.current?.for !== key) newId.current = { for: key, id: crypto.randomUUID() };
    const { id } = newId.current;
    const added = await callServer<Found>('/api/customers', {
      method: 'POST',
      recordId: id,
      ...limit,
      body: {
        id,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(digits ? { phone: phone.trim() } : {}),
      },
    });
    return added.id;
  }

  async function confirm() {
    setLooking(true);
    let customerId: string | null = null;
    try {
      customerId = await caller();
    } catch (error) {
      const lost = isNoAnswer(error);
      toast(
        !lost
          ? 'Could not save the caller. Check the number.'
          : device
            ? 'The caller could not be saved without internet. Write their number down.'
            : 'No connection, so the order was not sent.',
        { failed: true },
      );
      // The order is worth more than the name on it.
      if (!lost || !device) return;
    } finally {
      setLooking(false);
    }
    const pickupAt =
      pickup === '' ? null : new Date(Date.now() + Number(pickup) * 60_000).toISOString();
    await sendOrder({ phone: { customerId, pickupAt, pickup } });
  }

  return (
    <>
      <Header back={base} title="Phone order" />
      {usesList && (
        <div className="flex flex-col gap-3">
          <Field
            label="Caller's mobile"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            disabled={listOff}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
          <Field
            label="Caller's name"
            autoComplete="off"
            maxLength={80}
            disabled={listOff}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {listOff && <Reason>The customer list needs the internet. Write the number down.</Reason>}
        </div>
      )}
      <Select label="Pickup" value={pickup} options={PICKUP} onChange={setPickup} />
      {lines.length === 0 ? (
        <Empty title="No items yet" action={<a href={base}>Pick items</a>}>
          Pick them on the order pad, then come back with Phone.
        </Empty>
      ) : (
        <>
          <div className={`${CARD} flex items-center justify-between px-3 py-2`}>
            <span>{itemsText(pieces(cart.cart.lines))} at parcel prices</span>
            <a href={base} className="flex min-h-touch items-center text-primary">
              Edit items
            </a>
          </div>
          <Lines {...props} />
          <Total lines={lines} />
        </>
      )}
      <p className="text-on-surface-variant">Paid at pickup.</p>
      <div className={FOOT}>
        <Problem text={problem} />
        <Button block busy={busy || looking} disabled={blocked} onClick={() => void confirm()}>
          Send phone order
        </Button>
      </div>
    </>
  );
}
