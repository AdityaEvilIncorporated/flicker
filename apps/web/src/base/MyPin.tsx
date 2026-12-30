import { callServer } from '@flicker/dock-sdk/ui';
import { Button, Field, useToast } from '@flicker/ui';
import { useState, type FormEvent } from 'react';
import { offline } from '../offline/client';
import { Failure, Page, useSend } from './parts';

export function MyPin({ staffId }: { staffId: string }) {
  const [pins, setPins] = useState({ current: '', next: '', again: '' });
  const { busy, error, send, setError } = useSend();
  const toast = useToast();

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (pins.next !== pins.again) return setError('The two new PINs are not the same.');
    void send(async () => {
      await callServer('/api/staff-session/pin', {
        method: 'POST',
        body: { currentPin: pins.current, newPin: pins.next },
      });
      // So that the new PIN also works without the internet.
      await offline.signedIn({ staffId, pin: pins.next }).catch(() => undefined);
      toast('PIN changed');
      window.location.hash = '#/settings';
    });
  };
  const field = (key: keyof typeof pins, label: string) => (
    <Field
      label={label}
      type="password"
      inputMode="numeric"
      autoComplete="off"
      pattern="[0-9]{4}"
      maxLength={4}
      required
      value={pins[key]}
      onChange={(e) => setPins({ ...pins, [key]: e.target.value })}
    />
  );

  return (
    <Page title="Change my PIN">
      <form onSubmit={save} className="flex flex-col gap-4">
        {field('current', 'Current PIN')}
        {field('next', 'New PIN')}
        {field('again', 'New PIN again')}
        <Failure>{error}</Failure>
        <Button type="submit" block busy={busy}>
          Change PIN
        </Button>
      </form>
    </Page>
  );
}
