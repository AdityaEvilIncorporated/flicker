import { callServer, leaveTo, useDeviceRecords, useOnline, useServer } from '@flicker/dock-sdk/ui';
import { Button, Field, PageHeader, TextArea, useToast } from '@flicker/ui';
import { useId, useRef, useState } from 'react';
import { cleanNumber } from '../rules';
import {
  Foot,
  Hint,
  PAGE,
  Pick,
  post,
  Problem,
  problemText,
  refusalOf,
  RupeeField,
  useRecordId,
  useSaveHere,
  useWork,
  Waiting,
} from './common';
import {
  ADD_KIND,
  BOARD_HREF,
  DELIVERY_PATH,
  deliveryHref,
  readItems,
  readRupees,
  rupees,
  unsentCount,
  type Choices,
  type Whole,
} from './model';

const FROM = [
  { value: 'own', label: 'Phone or counter' },
  { value: 'app', label: 'An app' },
] as const;
const PAID = [
  { value: 'door', label: 'Cash at the door' },
  { value: 'paid', label: 'Paid already' },
] as const;
const digits = (text: string) => text.replaceAll(/\D/g, '');

/** Who it is for. Somebody who ordered before is filled in once their number is whole. */
function Who({
  phone,
  name,
  address,
  onPhone,
  onName,
  onAddress,
}: {
  phone: string;
  name: string;
  address: string;
  onPhone: (text: string) => void;
  onName: (text: string) => void;
  onAddress: (text: string) => void;
}) {
  const [known, setKnown] = useState(false);
  const now = useRef({ phone, name, address });
  now.current = { phone, name, address };
  async function look(typed: string) {
    setKnown(false);
    if (digits(typed).length < 10) return;
    try {
      const answer = await callServer<{
        known: { name: string | null; address: string | null } | null;
      }>(`${DELIVERY_PATH}/known`, { method: 'POST', body: { phone: typed.trim() } });
      // They typed on meanwhile.
      if (answer.known === null || now.current.phone !== typed) return;
      setKnown(true);
      if (now.current.name === '' && answer.known.name !== null) onName(answer.known.name);
      if (now.current.address === '' && answer.known.address !== null) {
        onAddress(answer.known.address);
      }
    } catch {
      // Only a help. They type it themselves, and a wrong number is refused on saving.
    }
  }
  return (
    <>
      <Field
        label="Mobile"
        type="tel"
        inputMode="tel"
        autoComplete="off"
        maxLength={20}
        value={phone}
        {...(known ? { hint: 'Ordered before' } : {})}
        onChange={(e) => {
          onPhone(e.target.value);
          now.current.phone = e.target.value;
          void look(e.target.value);
        }}
      />
      <Field
        label="Name"
        autoComplete="off"
        maxLength={80}
        value={name}
        onChange={(e) => onName(e.target.value)}
      />
      <TextArea
        label="Address and how to find it"
        rows={3}
        maxLength={400}
        value={address}
        onChange={(e) => onAddress(e.target.value)}
      />
    </>
  );
}

function App({
  apps,
  app,
  number,
  onApp,
  onNumber,
}: {
  apps: readonly string[];
  app: string;
  number: string;
  onApp: (text: string) => void;
  onNumber: (text: string) => void;
}) {
  const list = useId();
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field
        label="App"
        autoComplete="off"
        maxLength={40}
        list={list}
        value={app}
        onChange={(e) => onApp(e.target.value)}
      />
      <datalist id={list}>
        {apps.map((one) => (
          <option key={one} value={one} />
        ))}
      </datalist>
      <Field
        label="Order number"
        autoComplete="off"
        maxLength={60}
        value={number}
        onChange={(e) => onNumber(e.target.value)}
      />
    </div>
  );
}

/** What to collect follows the total until somebody types another sum. */
function Money({
  total,
  door,
  collect,
  fixedTotal,
  onTotal,
  onDoor,
  onCollect,
}: {
  total: string;
  door: boolean;
  collect: string | undefined;
  fixedTotal: boolean;
  onTotal: (text: string) => void;
  onDoor: (door: boolean) => void;
  onCollect: (text: string) => void;
}) {
  return (
    <>
      {!fixedTotal && <RupeeField label="Order total" value={total} onChange={onTotal} />}
      <Pick
        label="How it is paid"
        value={door ? 'door' : 'paid'}
        options={PAID}
        onChange={(value) => onDoor(value === 'door')}
      />
      {door && <RupeeField label="To collect" value={collect ?? total} onChange={onCollect} />}
    </>
  );
}

const PHONE_WRONG = 'Check the number, or leave it empty.';
const isWrongPhone = (phone: string) => {
  const count = digits(phone).length;
  return phone.trim() !== '' && (count < 10 || count > 15);
};

export function NewDelivery() {
  const choices = useServer<Choices>(`${DELIVERY_PATH}/choices`, { keep: true });
  const online = useOnline();
  const [from, setFrom] = useState<'own' | 'app'>('own');
  const [own, setOwn] = useState(false);
  const [app, setApp] = useState('');
  const [number, setNumber] = useState('');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [items, setItems] = useState('');
  const [total, setTotal] = useState('');
  const [door, setDoor] = useState<boolean>();
  const [collect, setCollect] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const customerId = useRef(crypto.randomUUID());
  const recordId = useRecordId();
  const unsent = unsentCount(useDeviceRecords());
  const saveHere = useSaveHere(unsent);
  const toast = useToast();
  const { run, busy } = useWork();

  const fromApp = from === 'app';
  const atDoor = door ?? !fromApp;
  const totalPaise = readRupees(total);
  const collectPaise = atDoor ? readRupees(collect ?? total) : 0;
  const withWho = !fromApp || own;
  const hasWho = withWho && (phone.trim() !== '' || name.trim() !== '');
  const ready =
    totalPaise !== undefined &&
    collectPaise !== undefined &&
    (fromApp ? app.trim() !== '' && cleanNumber(number) !== '' : hasWho) &&
    !(withWho && isWrongPhone(phone)) &&
    (hasWho || address.trim() === '' || !withWho);
  const needsServer = withWho && !online;

  const save = () =>
    run(
      async () => {
        if (totalPaise === undefined || collectPaise === undefined) return;
        setProblem(undefined);
        const plain = {
          app: fromApp ? { name: app.trim(), number: number.trim() } : null,
          ...{ lines: readItems(items), totalPaise, collectPaise },
        };
        if (fromApp && !hasWho) {
          // Nothing about a customer: this one can wait on the device.
          const body = { ...plain, customer: null, address: null };
          const id = recordId(body);
          const how = await saveHere(ADD_KIND, '/deliveries', body, id, plain);
          toast(how === 'sent' ? 'Delivery added' : 'Saved on this device');
          return leaveTo(how === 'sent' ? deliveryHref(id) : BOARD_HREF);
        }
        const body = {
          ...plain,
          customer: {
            id: customerId.current,
            ...(name.trim() === '' ? {} : { name: name.trim() }),
            ...(phone.trim() === '' ? {} : { phone: phone.trim() }),
          },
          address: address.trim() === '' ? null : address.trim(),
        };
        const id = recordId(body);
        await post('/deliveries', id, body);
        toast('Delivery added');
        leaveTo(deliveryHref(id));
      },
      (error) => setProblem(problemText(error)),
    );

  return (
    <div className={PAGE}>
      <PageHeader title="Add a delivery" back={BOARD_HREF} />
      <Pick label="Where it came from" value={from} options={FROM} onChange={setFrom} />
      {fromApp && (
        <App
          apps={choices.data?.apps ?? []}
          {...{ app, number }}
          onApp={setApp}
          onNumber={setNumber}
        />
      )}
      {withWho && (
        <Who
          {...{ phone, name, address }}
          onPhone={setPhone}
          onName={setName}
          onAddress={setAddress}
        />
      )}
      {fromApp && !own && (
        <Button look="quiet" className="self-start" onClick={() => setOwn(true)}>
          We deliver it ourselves
        </Button>
      )}
      <TextArea
        label="Items"
        hint="One on each line, such as 2 Masala Dosa"
        rows={4}
        value={items}
        onChange={(e) => setItems(e.target.value)}
      />
      <Money
        {...{ total, collect }}
        door={atDoor}
        fixedTotal={false}
        onTotal={setTotal}
        onDoor={setDoor}
        onCollect={setCollect}
      />
      {withWho && isWrongPhone(phone) && <Hint>{PHONE_WRONG}</Hint>}
      {needsServer && (
        <Hint>
          A customer needs the internet. Without it you can add an app’s order that the app
          delivers.
        </Hint>
      )}
      <Problem text={problem} />
      <Foot>
        <Button block busy={busy} disabled={!ready || needsServer} onClick={() => void save()}>
          Add delivery
        </Button>
      </Foot>
    </div>
  );
}

export function ChangeDelivery({ id }: { id: string }) {
  const { data, error, reload } = useServer<Whole>(`${DELIVERY_PATH}/deliveries/${id}`);
  const choices = useServer<Choices>(`${DELIVERY_PATH}/choices`);
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Change details" back={deliveryHref(id)} />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  return <Change one={data} apps={choices.data?.apps ?? []} />;
}

function Change({ one, apps }: { one: Whole; apps: readonly string[] }) {
  const { id, customer } = one;
  const [hasApp, setHasApp] = useState(one.app !== null);
  const [app, setApp] = useState(one.app ?? '');
  const [number, setNumber] = useState(one.appNumber ?? '');
  const [other, setOther] = useState(!customer);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState(one.address ?? '');
  const was = one.collectPaise ?? 0;
  const [total, setTotal] = useState(() => String((one.totalPaise ?? 0) / 100));
  const [door, setDoor] = useState(was > 0);
  const [collect, setCollect] = useState<string | undefined>(() =>
    was > 0 ? String(was / 100) : undefined,
  );
  const [problem, setProblem] = useState<string>();
  const customerId = useRef(crypto.randomUUID());
  const recordId = useRecordId();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();

  const totalPaise = readRupees(total);
  const collectPaise = door ? readRupees(collect ?? total) : 0;
  const typedWho = other && (phone.trim() !== '' || name.trim() !== '');
  const hasWho = typedWho || (!other && customer != null);
  const ready =
    totalPaise !== undefined &&
    collectPaise !== undefined &&
    (!hasApp || (app.trim() !== '' && cleanNumber(number) !== '')) &&
    !(other && isWrongPhone(phone)) &&
    (hasWho || address.trim() === '');

  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = {
          app: hasApp ? { name: app.trim(), number: number.trim() } : null,
          ...(typedWho
            ? {
                customer: {
                  id: customerId.current,
                  ...(name.trim() === '' ? {} : { name: name.trim() }),
                  ...(phone.trim() === '' ? {} : { phone: phone.trim() }),
                },
              }
            : {}),
          address: address.trim() === '' ? null : address.trim(),
          ...(one.orderId === null ? { totalPaise } : {}),
          // An order that was paid has nothing to collect, and nobody typed that.
          ...(collectPaise === was ? {} : { collectPaise }),
        };
        await post(`/deliveries/${id}`, recordId(body), body);
        toast('Saved');
        leaveTo(deliveryHref(id));
      },
      (error) =>
        setProblem(
          refusalOf(error) === 'number_taken'
            ? 'Another delivery has this order number.'
            : problemText(error),
        ),
    );

  return (
    <div className={PAGE}>
      <PageHeader title="Change details" back={deliveryHref(id)} />
      {other ? (
        <Who
          {...{ phone, name, address }}
          onPhone={setPhone}
          onName={setName}
          onAddress={setAddress}
        />
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="text-title break-words">{customer?.name ?? 'Customer without a name'}</p>
            <Button
              look="secondary"
              onClick={() => {
                setOther(true);
                setAddress('');
              }}
            >
              Somebody else
            </Button>
          </div>
          <TextArea
            label="Address and how to find it"
            rows={3}
            maxLength={400}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </>
      )}
      {other && isWrongPhone(phone) && <Hint>{PHONE_WRONG}</Hint>}
      {one.orderPaid ? (
        <Hint>The order is paid with {rupees(one.totalPaise ?? 0)}. Nothing is collected.</Hint>
      ) : (
        <Money
          {...{ total, door, collect }}
          fixedTotal={one.orderId !== null}
          onTotal={setTotal}
          onDoor={setDoor}
          onCollect={setCollect}
        />
      )}
      {hasApp ? (
        <App {...{ apps, app, number }} onApp={setApp} onNumber={setNumber} />
      ) : (
        <Button look="quiet" className="self-start" onClick={() => setHasApp(true)}>
          It came through an app
        </Button>
      )}
      <Problem text={problem} />
      <Foot>
        <Button block busy={busy} disabled={!ready || !online} onClick={() => void save()}>
          Save
        </Button>
      </Foot>
    </div>
  );
}
