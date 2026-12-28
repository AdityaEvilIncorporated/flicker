import { callServer, useServer } from '@flicker/dock-sdk/ui';
import { Button, Chip, Dialog, Field, Sheet, useToast } from '@flicker/ui';
import { useState, type FormEvent } from 'react';
import { useOfflineStatus } from '../offline/SyncBadge';
import { flags } from './flags';
import { Failure, LIST, Page, ROW, RowText, useSend, Waiting } from './parts';

interface Device {
  id: string;
  name: string;
  idleLockMinutes: number;
  lastUsedAt: string | null;
  removedAt: string | null;
}

const when = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const used = (d: Device) =>
  d.lastUsedAt ? `Last used ${when.format(new Date(d.lastUsedAt))}` : 'Not used yet';

export function Devices({ away }: { away: boolean }) {
  const { data, error, reload } = useServer<{ devices: Device[] }>('/api/devices');
  const [open, setOpen] = useState<Device>();
  const live = data?.devices.filter((d) => !d.removedAt);
  const gone = data?.devices.filter((d) => d.removedAt);

  return (
    <Page>
      {away && (
        <a href="#/settings/device-setup" className="text-primary">
          Use this browser for staff
        </a>
      )}
      {!live ? (
        <Waiting error={error} retry={reload} />
      ) : live.length === 0 ? (
        <p>No devices yet. Sign in by email on the phone or till, then name it there.</p>
      ) : (
        <ul aria-label="Devices" className={LIST}>
          {live.map((d) => (
            <li key={d.id}>
              <button type="button" className={ROW} onClick={() => setOpen(d)}>
                <RowText title={d.name} note={used(d)} />
                <ThisDevice away={away} id={d.id} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {gone && gone.length > 0 && (
        <section aria-labelledby="removed">
          <h2 id="removed" className="mb-2 text-title">
            Removed
          </h2>
          <ul className={LIST}>
            {gone.map((d) => (
              <li key={d.id} className={ROW}>
                <RowText title={d.name} note={used(d)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <Sheet open={open !== undefined} onClose={() => setOpen(undefined)} title="Device">
        {open && (
          <DeviceForm
            key={open.id}
            device={open}
            onSaved={() => {
              setOpen(undefined);
              reload();
            }}
          />
        )}
      </Sheet>
    </Page>
  );
}

/** Marks the row of the device in the person's hand, so they do not remove it by mistake. */
function ThisDevice({ away, id }: { away: boolean; id: string }) {
  if (away) return null;
  return <ThisDeviceAsked id={id} />;
}

function ThisDeviceAsked({ id }: { id: string }) {
  const { data } = useServer<{ device: { id: string } }>('/api/device');
  return data?.device.id === id ? <Chip status="synced" label="This device" /> : null;
}

function DeviceForm({ device, onSaved }: { device: Device; onSaved: () => void }) {
  const [name, setName] = useState(device.name);
  const [minutes, setMinutes] = useState(String(device.idleLockMinutes));
  const [confirming, setConfirming] = useState(false);
  const { busy, error, send } = useSend();
  const toast = useToast();

  const save = (event: FormEvent) => {
    event.preventDefault();
    void send(async () => {
      await callServer(`/api/devices/${device.id}`, {
        method: 'PATCH',
        body: { name, idleLockMinutes: Number(minutes) },
      });
      toast('Saved');
      onSaved();
    });
  };
  const remove = () =>
    void send(async () => {
      setConfirming(false);
      await callServer(`/api/devices/${device.id}/remove`, { method: 'POST', body: {} });
      toast('Device removed');
      onSaved();
    });

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <Field
        label="Device name"
        required
        maxLength={60}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label="Lock the screen after (minutes)"
        type="number"
        inputMode="numeric"
        min={1}
        max={720}
        required
        value={minutes}
        onChange={(e) => setMinutes(e.target.value)}
      />
      <Failure>{error}</Failure>
      <Button type="submit" block busy={busy}>
        Save
      </Button>
      <Button look="danger" block disabled={busy} onClick={() => setConfirming(true)}>
        Remove device
      </Button>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Remove ${device.name}?`}
        actions={
          <>
            <Button look="secondary" onClick={() => setConfirming(false)}>
              Keep device
            </Button>
            <Button look="danger" onClick={remove}>
              Remove
            </Button>
          </>
        }
      >
        <p>
          It stops working at once. Records on it that were not sent yet wait until it is set up
          again.
        </p>
      </Dialog>
    </form>
  );
}

const SUGGESTED = ['Counter', 'Waiter phone', 'Kitchen screen'];

/** The owner, signed in by email on a new phone or till, names it. Staff use it from then on. */
export function DeviceSetup({ onDone }: { onDone: () => Promise<unknown> }) {
  const { data, error, reload } = useServer<{ outlets: { id: string; name: string }[] }>(
    '/api/outlets',
  );
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [chosen, setOutlet] = useState<string>();
  const sending = useSend();
  const { waiting, stuck } = useOfflineStatus();
  const outlets = data?.outlets;
  const outletId = chosen ?? outlets?.[0]?.id;

  const save = (event: FormEvent) => {
    event.preventDefault();
    void sending.send(async () => {
      await callServer('/api/devices', { method: 'POST', body: { id, name, outletId } });
      flags.setDevice(true);
      flags.setUnheard(false);
      window.location.hash = '';
      await onDone();
    });
  };

  if (!outlets) {
    return (
      <Page>
        <Waiting error={error} retry={reload} />
      </Page>
    );
  }
  return (
    <Page>
      <form onSubmit={save} className="flex flex-col gap-4">
        <p>
          Staff will sign in here with their PIN. You are signed out of email on this browser, so
          add your own PIN first.
        </p>
        {waiting + stuck > 0 && (
          <p role="status">This browser still holds records that were not sent.</p>
        )}
        <Field
          label="Device name"
          required
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="flex flex-wrap gap-2">
          {SUGGESTED.map((s) => (
            <Button key={s} look="secondary" onClick={() => setName(s)}>
              {s}
            </Button>
          ))}
        </div>
        {outlets.length > 1 && (
          <label className="flex flex-col gap-1 text-label">
            Outlet
            <select
              className="min-h-touch rounded-md border border-outline bg-surface-bright px-3 text-body-lg"
              value={outletId}
              onChange={(e) => setOutlet(e.target.value)}
            >
              {outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {outlets.length === 0 && <p>This restaurant has no outlet yet.</p>}
        <Failure>{sending.error}</Failure>
        <Button type="submit" block busy={sending.busy} disabled={!outletId}>
          Set up device
        </Button>
      </form>
    </Page>
  );
}
