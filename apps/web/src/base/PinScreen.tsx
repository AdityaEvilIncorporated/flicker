import { Button, PinPad } from '@flicker/ui';
import { ArrowLeft } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { enterPin, type PinChoices, type Someone } from './sign-in';
import { ROLE_NAMES } from './roles';

const OwnerPinReset = lazy(() => import('./OwnerPinReset'));

const PERSON =
  'flex min-h-16 w-full items-center justify-between gap-3 rounded-md border border-outline-variant bg-surface-bright px-4 py-3 text-left';

/**
 * Pick your name, then enter your PIN. Used to sign in, to unlock, and to change who is using the
 * device; `onCancel` is given only for the last.
 */
export function PinScreen({
  choices,
  onSignedIn,
  onCancel,
  onBusy,
  direct = false,
}: {
  choices: PinChoices;
  onSignedIn: () => Promise<void>;
  onCancel?: () => void;
  /** Told while something is being typed that a reload would lose. */
  onBusy?: (busy: boolean) => void;
  /** Start at the PIN of whoever was here last. */
  direct?: boolean;
}) {
  const last = choices.people.find((p) => p.id === choices.lastId);
  const [chosen, setChosen] = useState(direct ? last : undefined);
  const [forgot, setForgot] = useState(false);
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);

  const choose = (person: Someone | undefined) => {
    setError(undefined);
    setChosen(person);
    onBusy?.(person !== undefined);
  };
  const submit = async (pin: string) => {
    if (!chosen) return;
    setChecking(true);
    setError(undefined);
    const { message, recheck } = await enterPin(chosen.id, pin);
    if (message === undefined) onBusy?.(false);
    if (message === undefined || recheck) await onSignedIn();
    setError(message);
    setChecking(false);
  };

  if (forgot) {
    return (
      <Suspense>
        <OwnerPinReset
          owners={choices.people.filter((p) => p.role === 'owner')}
          onDone={() => {
            setForgot(false);
            onBusy?.(false);
          }}
        />
      </Suspense>
    );
  }

  if (chosen) {
    return (
      <div className="mx-auto flex max-w-sm flex-col items-center gap-4">
        <div className="self-start">
          <Button
            look="quiet"
            icon={<ArrowLeft aria-hidden className="size-5" />}
            onClick={() => choose(undefined)}
          >
            Back
          </Button>
        </div>
        <div className="text-center">
          <h2 className="text-heading">{chosen.name}</h2>
          <p className="text-on-surface-variant">Enter your 4-digit PIN</p>
        </div>
        <PinPad onSubmit={(pin) => void submit(pin)} error={error} disabled={checking} />
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-sm flex-col gap-3">
      {onCancel && (
        <div>
          <Button look="quiet" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
      <h2 className="text-heading">{last && !onCancel ? 'Screen locked' : 'Who is signing in?'}</h2>
      {choices.offline && (
        <p className="text-on-surface-variant">
          No connection. Only people who used this device recently are listed.
        </p>
      )}
      {last && !onCancel && (
        <Button block onClick={() => choose(last)}>
          Unlock as {last.name}
        </Button>
      )}
      {choices.people.length === 0 && <p>No staff yet. The owner adds them in Settings.</p>}
      <ul aria-label="Staff" className="flex flex-col gap-2">
        {choices.people.map((person) => (
          <li key={person.id}>
            <button type="button" className={PERSON} onClick={() => choose(person)}>
              <span className="min-w-0 truncate text-title">{person.name}</span>
              <span className="text-on-surface-variant">{ROLE_NAMES[person.role]}</span>
            </button>
          </li>
        ))}
      </ul>
      {!choices.offline && !onCancel && choices.people.some((p) => p.role === 'owner') && (
        <Button
          look="quiet"
          onClick={() => {
            setForgot(true);
            onBusy?.(true);
          }}
        >
          Owner forgot PIN
        </Button>
      )}
    </div>
  );
}
