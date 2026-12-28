import { callServer } from '@flicker/dock-sdk/ui';
import { Button, Field, useToast } from '@flicker/ui';
import { useState, type FormEvent } from 'react';
import EmailSignIn from './EmailSignIn';
import { Failure, useSend } from './parts';
import type { Someone } from './sign-in';

/**
 * An owner who forgot their PIN proves it is them by email, then chooses a new one. The server
 * allows only that on a shared device, and ends the email sign-in with it.
 */
export default function OwnerPinReset({
  owners,
  onDone,
}: {
  owners: readonly Someone[];
  onDone: () => void;
}) {
  const [proved, setProved] = useState(false);
  const [staffId, setStaffId] = useState(owners[0]?.id ?? '');
  const [pin, setPin] = useState('');
  const { busy, error, send } = useSend();
  const toast = useToast();

  const leave = () => {
    // Nothing of the email sign-in may stay on a shared device.
    void callServer('/api/auth/sign-out', { method: 'POST', body: {}, quiet: true }).catch(
      () => undefined,
    );
    onDone();
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    void send(async () => {
      await callServer('/api/staff/owner-pin', {
        method: 'POST',
        body: { staffId, pin },
        quiet: true,
      });
      toast('PIN changed. Sign in with it now.');
      onDone();
    });
  };

  return (
    <div className="mx-auto flex max-w-sm flex-col gap-4">
      {proved ? (
        <form onSubmit={save} className="flex flex-col gap-4">
          <h2 className="text-heading">New owner PIN</h2>
          {owners.length > 1 && (
            <label className="flex flex-col gap-1 text-label">
              Who are you?
              <select
                className="min-h-touch rounded-md border border-outline bg-surface-bright px-3 text-body-lg"
                value={staffId}
                onChange={(e) => setStaffId(e.target.value)}
              >
                {owners.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Field
            label="New PIN"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            pattern="[0-9]{4}"
            maxLength={4}
            required
            value={pin}
            onChange={(e) => setPin(e.target.value)}
          />
          <Failure>{error}</Failure>
          <Button type="submit" block busy={busy}>
            Save PIN
          </Button>
        </form>
      ) : (
        <EmailSignIn onSignedIn={() => Promise.resolve(setProved(true))} />
      )}
      <Button look="quiet" onClick={leave}>
        Cancel
      </Button>
    </div>
  );
}
