import { callServer, useServer } from '@flicker/dock-sdk/ui';
import { Button, Chip, Dialog, Field, Sheet, useToast } from '@flicker/ui';
import { useState, type FormEvent } from 'react';
import { useOfflineStatus } from '../offline/SyncBadge';
import { flags } from './flags';
import { KitchenScreenMark, NewDevice } from './NewDevice';
import { Failure, LinkRow, LIST, Page, ROW, RowText, useSend, Waiting } from './parts';

interface Device {
  id: string;
  name: string;
  idleLockMinutes: number;
  kitchenScreen: boolean;
  /** Only when they are at several. */
  outletName?: string;
  lastUsedAt: string | null;
  removedAt: string | null;
}

const when = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const used = (d: Device) =>
  [
    ...(d.outletName === undefined ? [] : [`At ${d.outletName}`]),
    d.lastUsedAt ? `Last used ${when.format(new Date(d.lastUsedAt))}` : 'Not used yet',
  ].join('. ');

interface DevicesProps {
  away: boolean;
  /** The app itself has to know when this device changed. */
  onChanged: () => Promise<unknown>;
}

export function Devices(props: DevicesProps) {
  return props.away ? <DevicesList {...props} /> : <DevicesWithCurrent {...props} />;
}

function DevicesWithCurrent(props: DevicesProps) {
  const { data } = useServer<{ device: { id: string } }>('/api/device');
  return <DevicesList {...props} thisDeviceId={data?.device.id} />;
}

function DevicesList({
  away,
  onChanged,
  thisDeviceId,
}: DevicesProps & { thisDeviceId?: string | undefined }) {
  const { data, error, reload } = useServer<{ devices: Device[] }>('/api/devices');
  const [open, setOpen] = useState<Device>();
  const live = data?.devices.filter((d) => !d.removedAt);
  const gone = data?.devices.filter((d) => d.removedAt);

  return (
    <Page title="Devices">
      {away && (
        <ul className={LIST}>
          <LinkRow
            href="#/settings/add-device"
            title="Add a phone or till"
            note="It scans a code from this screen"
          />
          <LinkRow href="#/settings/device-setup" title="Use this browser for staff" />
        </ul>
      )}
      {!live ? (
        <Waiting error={error} retry={reload} />
      ) : live.length === 0 ? (
        <p>No devices yet.</p>
      ) : (
        <ul aria-label="Devices" className={LIST}>
          {live.map((d) => (
            <li key={d.id}>
              <button type="button" className={ROW} onClick={() => setOpen(d)}>
                <RowText title={d.name} note={used(d)} />
                {thisDeviceId === d.id && <Chip status="synced" label="This device" />}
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
              if (open.id === thisDeviceId) void onChanged();
            }}
          />
        )}
      </Sheet>
    </Page>
  );
}

function DeviceForm({ device, onSaved }: { device: Device; onSaved: () => void }) {
  const [name, setName] = useState(device.name);
  const [minutes, setMinutes] = useState(String(device.idleLockMinutes));
  const [kitchenScreen, setKitchenScreen] = useState(device.kitchenScreen);
  const [confirming, setConfirming] = useState(false);
  const { busy, error, send } = useSend();
  const toast = useToast();

  const save = (event: FormEvent) => {
    event.preventDefault();
    void send(async () => {
      await callServer(`/api/devices/${device.id}`, {
        method: 'PATCH',
        body: { name, idleLockMinutes: Number(minutes), kitchenScreen },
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
      <KitchenScreenMark checked={kitchenScreen} onChange={setKitchenScreen} />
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

/** The owner, signed in by email on a new phone or till, names it. Staff use it from then on. */
export function DeviceSetup({ onDone }: { onDone: () => Promise<unknown> }) {
  const [id] = useState(() => crypto.randomUUID());
  const { waiting, stuck } = useOfflineStatus();
  return (
    <Page title="Use this browser for staff">
      <NewDevice
        action="Set up device"
        onSave={async (device) => {
          await callServer('/api/devices', { method: 'POST', body: { id, ...device } });
          flags.setDevice(true);
          flags.setUnheard(false);
          window.location.hash = '';
          await onDone();
        }}
      >
        <p>
          Staff will sign in here with their PIN. You are signed out of email on this browser, so
          add your own PIN first.
        </p>
        {waiting + stuck > 0 && (
          <p role="status">This browser still holds records that were not sent.</p>
        )}
      </NewDevice>
    </Page>
  );
}
