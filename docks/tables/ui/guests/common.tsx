import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading, useToast } from '@flicker/ui';
import { CloudOff, Minus, Phone, Plus } from 'lucide-react';
import { useState } from 'react';
import { problemText, useOnline } from '../floor/common';

export function Waiting({
  what,
  error,
  reload,
}: {
  what: string;
  error: ServerError | undefined;
  reload: () => void;
}) {
  if (!error) return <Loading onRetry={() => reload()} />;
  return (
    <ErrorState
      title={error.code === 'OFFLINE' ? 'No connection' : `Could not load ${what}`}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {error.code === 'OFFLINE' ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

/** Shown while the last answer may be old. */
export function OldNote({ error }: { error: ServerError | undefined }) {
  const online = useOnline();
  if (online && error === undefined) return null;
  return (
    <p
      role="status"
      className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      <CloudOff aria-hidden className="size-5 shrink-0" />
      {online
        ? 'Could not refresh. This may be out of date.'
        : 'No internet. This may be out of date, and a change needs a connection.'}
    </p>
  );
}

/** Fetches the number, which is written down in the activity log, and opens the dialler. */
export function CallButton({ customerId }: { customerId: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState<string>();
  const about = `phone ${customerId}`;

  if (phone !== undefined) {
    return (
      <a
        href={`tel:${phone}`}
        className="flex min-h-touch items-center justify-center gap-2 rounded border border-outline bg-surface-bright px-4 text-label-lg"
      >
        <Phone aria-hidden className="size-5" />
        {phone}
      </a>
    );
  }
  return (
    <Button
      look="secondary"
      busy={busy}
      icon={<Phone aria-hidden className="size-5" />}
      onClick={async () => {
        setBusy(true);
        try {
          const found = await callServer<{ phone: string | null }>(
            `/api/customers/${customerId}/phone`,
            { method: 'POST', body: {}, recordId: crypto.randomUUID() },
          );
          if (found.phone === null) return toast('No number is saved', { failed: true, about });
          toast.worked(about);
          setPhone(found.phone);
          window.location.href = `tel:${found.phone}`;
        } catch (error) {
          toast(problemText(error), { failed: true, about });
        } finally {
          setBusy(false);
        }
      }}
    >
      Call
    </Button>
  );
}

export function Stepper({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex items-center justify-between gap-2">
      <span className="text-label">{label}</span>
      <span className="flex items-center gap-2">
        <Button
          look="secondary"
          aria-label={`Fewer ${label.toLowerCase()}`}
          disabled={value <= 1}
          onClick={() => onChange(value - 1)}
          icon={<Minus aria-hidden className="size-5" />}
        />
        <span aria-live="polite" className="w-8 text-center text-heading">
          {value}
        </span>
        <Button
          look="secondary"
          aria-label={`More ${label.toLowerCase()}`}
          disabled={value >= 999}
          onClick={() => onChange(value + 1)}
          icon={<Plus aria-hidden className="size-5" />}
        />
      </span>
    </div>
  );
}

/**
 * Says what was saved. A number that was there already keeps the name its record has, which may not
 * be the one just typed, so that is said. The name is asked for here: this dock keeps none.
 */
export function useAdded() {
  const toast = useToast();
  return async (answer: unknown, typed: string) => {
    const { existing, customerId } = answer as { existing: boolean; customerId: string };
    const record = existing
      ? await callServer<{ name: string | null }>(`/api/customers/${customerId}`).catch(
          () => undefined,
        )
      : undefined;
    const name = record?.name;
    if (name != null && name !== typed.trim()) {
      toast(`Saved as ${name}: that number is already theirs`);
    } else {
      toast(`${typed.trim()} added`);
    }
  };
}
