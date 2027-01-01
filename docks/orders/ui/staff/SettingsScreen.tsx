import { callServer, ServerError, useDevice, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Field, useToast } from '@flicker/ui';
import { useState } from 'react';
import { CARD, OfflineNote, Pills, problemText, useFresh, useSave, Waiting } from './common';
import { keepLetter } from './token';

interface Settings {
  docks: { dockId: string; settings: { key: string; value: unknown }[] }[];
}

export default function SettingsScreen({ canChange }: ScreenProps) {
  const { data, error, reload } = useFresh<Settings>('/api/settings');
  const { run, busy } = useSave();
  const toast = useToast();
  const values = data?.docks.find((d) => d.dockId === 'orders')?.settings;
  const value = (key: string) => values?.find((s) => s.key === key)?.value === true;

  const set = (key: string, on: boolean) =>
    run(async () => {
      try {
        await callServer('/api/settings/orders', { method: 'PATCH', body: { [key]: on } });
        toast.worked(`setting ${key}`);
      } catch (failure) {
        toast(problemText(failure), { failed: true, about: `setting ${key}` });
      }
      reload();
    });

  const choose = (key: string, label: string, yes: string, no: string) => (
    <div className="flex flex-col gap-2 p-4">
      <p>{label}</p>
      <Pills
        label={label}
        value={value(key) ? 'yes' : 'no'}
        disabled={busy || !canChange}
        options={[
          ['yes', yes],
          ['no', no],
        ]}
        onChange={(v) => void set(key, v === 'yes')}
      />
    </div>
  );

  return (
    <div className="column flex flex-col gap-3">
      <OfflineNote />
      {!values ? (
        <Waiting error={error} reload={reload} what="the settings" />
      ) : (
        <div className={CARD}>
          {choose('counterPayFirst', 'Counter orders', 'Pay first', 'Pay later')}
          {value('counterPayFirst') &&
            choose('kitchenAfterPayment', 'Kitchen starts', 'After payment', 'At once')}
          <p className="flex justify-between px-4 py-3">
            <span>Table and phone orders</span>
            <span className="text-on-surface-variant">Pay later</span>
          </p>
          <p className="flex justify-between px-4 py-3">
            <span>Token numbers</span>
            <span className="text-on-surface-variant">Start again each day</span>
          </p>
          {canChange && <Letter />}
        </div>
      )}
    </div>
  );
}

/** Only a shared device has a letter of its own. */
function Letter() {
  const [current, setCurrent] = useState<string>();
  const [text, setText] = useState('');
  const [none, setNone] = useState(false);
  const [asked, setAsked] = useState(false);
  const device = useDevice();
  const { run, busy } = useSave();
  const toast = useToast();

  if (!asked) {
    setAsked(true);
    void callServer<{ letter: string }>('/api/docks/orders/tokens/mine', {
      method: 'POST',
      body: {},
      quiet: true,
    }).then(
      (r) => setCurrent(r.letter),
      (error: unknown) => {
        if (error instanceof ServerError && error.code === 'DEVICE_REQUIRED') setNone(true);
      },
    );
  }
  if (none) {
    return (
      <p className="px-4 py-3 text-on-surface-variant">
        Token letters belong to shared devices. Open this on the counter device to set its letter.
      </p>
    );
  }
  if (current === undefined) return null;
  const wanted = text.toUpperCase();
  const fits = /^[A-HJ-NP-Z]{1,3}$/.test(wanted);
  return (
    <form
      className="flex flex-col gap-2 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          try {
            const r = await callServer<{ day: string; letter: string; next: number }>(
              '/api/docks/orders/tokens/letter',
              {
                method: 'POST',
                body: { letter: wanted },
              },
            );
            // This device counts by itself, so it has to know the new letter too.
            if (device) await keepLetter(device, { ...r, number: r.next });
            setCurrent(r.letter);
            setText('');
            toast('Token letter saved', { about: 'token letter' });
          } catch (failure) {
            toast(problemText(failure), { failed: true, about: 'token letter' });
          }
        });
      }}
    >
      <p>
        This device's token letter: <strong>{current}</strong>
      </p>
      <Field
        label="New letter"
        hint="One to three letters, without I or O"
        value={text}
        maxLength={3}
        onChange={(e) => setText(e.target.value)}
      />
      <Button type="submit" look="secondary" busy={busy} disabled={!fits}>
        Change letter
      </Button>
    </form>
  );
}
