import { callServer, useServer } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, Dialog, Field, QrDisplay } from '@flicker/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { holdScreen } from './hold';
import { isCode, isNoAnswer, timed } from './sign-in';
import { Failure, LIST, LinkRow, Page, ROW, RowText, useSend, Waiting } from './parts';

interface Setup {
  totpURI: string;
  recoveryCodes: string[];
}

type Step =
  | { at: 'confirm'; setup: Setup }
  | { at: 'renew' }
  /** `signedIn` is false when the new sign-in was lost on the way: the second step brings it back. */
  | { at: 'codes'; codes: readonly string[]; signedIn: boolean; renewed?: boolean }
  | { at: 'second_step' };

export function Security({
  away,
  onSignedOut,
}: {
  away: boolean;
  onSignedOut: () => Promise<unknown>;
}) {
  // Nothing else to tap while the key or the codes are on the screen.
  const [settingUp, setSettingUp] = useState(false);
  return (
    <Page title="Security">
      {away ? (
        <EmailSecurity onSignedOut={onSignedOut} onSettingUp={setSettingUp} />
      ) : (
        <p>
          Two-step sign-in belongs to your email sign-in. Sign in by email on your own phone or
          computer to change it.
        </p>
      )}
      {!settingUp && (
        <ul className={LIST}>
          <LinkRow
            href="#/settings/devices"
            title="Devices"
            note="Screen lock time, and removing a lost phone"
          />
        </ul>
      )}
    </Page>
  );
}

function EmailSecurity({
  onSignedOut,
  onSettingUp,
}: {
  onSignedOut: () => Promise<unknown>;
  onSettingUp: (on: boolean) => void;
}) {
  const { data, error, reload } = useServer<{ twoFactorEnabled: boolean }>('/api/auth/session');
  const [step, setStep] = useState<Step>();
  const [leaving, setLeaving] = useState(false);
  const sending = useSend();
  useEffect(() => () => holdScreen(false), []);

  const go = (next: Step | undefined) => {
    setStep(next);
    onSettingUp(next !== undefined);
  };
  /** Back to the list, and the app asks again who is signed in. */
  const finish = () => {
    holdScreen(false);
    go(undefined);
    reload();
  };

  if (step?.at === 'confirm') {
    const { setup } = step;
    return (
      <Confirm
        setup={setup}
        onDone={(signedIn) => go({ at: 'codes', codes: setup.recoveryCodes, signedIn })}
        onStop={finish}
      />
    );
  }
  if (step?.at === 'renew') {
    return (
      <Renew
        onDone={(codes) => go({ at: 'codes', codes, signedIn: true, renewed: true })}
        onStop={finish}
      />
    );
  }
  if (step?.at === 'codes') {
    const { codes, signedIn, renewed } = step;
    return (
      <Codes
        codes={codes}
        renewed={renewed === true}
        onDone={() => (signedIn ? finish() : go({ at: 'second_step' }))}
      />
    );
  }
  if (step?.at === 'second_step') return <SecondStep onDone={finish} />;
  if (!data) return <Waiting error={error} retry={reload} />;

  const start = () =>
    void sending.send(async () => {
      try {
        const answer = await callServer<Setup>('/api/auth/two-factor/setup', {
          method: 'POST',
          body: {},
          quiet: true,
        });
        go({ at: 'confirm', setup: answer });
      } catch (caught) {
        if (!isCode(caught, 'UNAUTHORIZED')) throw caught;
        sending.setError('Sign out, sign in by email again, then set this up within 10 minutes.');
      }
    });
  const everywhere = () =>
    void sending.send(async () => {
      setLeaving(false);
      await callServer('/api/auth/sign-out-everywhere', { method: 'POST', body: {} });
      await onSignedOut();
    });

  return (
    <>
      <ul className={LIST}>
        <li className={ROW}>
          <RowText title="Two-step sign-in" note={data.twoFactorEnabled ? 'On' : 'Off'} />
          {!data.twoFactorEnabled && (
            <Button look="quiet" busy={sending.busy} onClick={start}>
              Set up
            </Button>
          )}
        </li>
        {data.twoFactorEnabled && (
          <li className={ROW}>
            <RowText title="Recovery codes" note="For when you lose your phone" />
            <Button
              look="quiet"
              className="shrink-0 whitespace-nowrap"
              onClick={() => go({ at: 'renew' })}
            >
              Make new
            </Button>
          </li>
        )}
      </ul>
      <Failure>{sending.error}</Failure>
      <Button look="secondary" block onClick={() => setLeaving(true)}>
        Sign out everywhere
      </Button>
      <Dialog
        open={leaving}
        onClose={() => setLeaving(false)}
        title="Sign out everywhere?"
        actions={
          <>
            <Button look="secondary" onClick={() => setLeaving(false)}>
              Stay signed in
            </Button>
            <Button look="danger" onClick={everywhere}>
              Sign out everywhere
            </Button>
          </>
        }
      >
        <p>Ends your email sign-in on every phone and computer. Staff PINs are not affected.</p>
      </Dialog>
    </>
  );
}

/**
 * Step 1: put the key into an authenticator app and prove that it works. The answer brings a new
 * sign-in and may be lost, so the screen is held from here until the codes are saved.
 */
function Confirm({
  setup,
  onDone,
  onStop,
}: {
  setup: Setup;
  onDone: (signedIn: boolean) => void;
  onStop: () => void;
}) {
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  /** No answer came, so two-step may be on or not. */
  const [unsure, setUnsure] = useState(false);
  const { busy, error, send, setError } = useSend();
  const key = new URL(setup.totpURI).searchParams.get('secret') ?? '';

  const turnOn = (event: FormEvent) => {
    event.preventDefault();
    void send(async () => {
      holdScreen(true);
      try {
        await timed('/api/auth/two-factor/confirm', {
          method: 'POST',
          body: { code },
          quiet: true,
        });
        return onDone(true);
      } catch (caught) {
        // Refused as already on: an earlier answer was lost.
        const lost = isNoAnswer(caught);
        if (lost || isCode(caught, 'FORBIDDEN')) {
          if (lost) setUnsure(true);
          const now = await timed<{ status: string; twoFactorEnabled: boolean }>(
            '/api/auth/session',
            { quiet: true },
          ).catch(() => undefined);
          if (now?.twoFactorEnabled) return onDone(now.status === 'signed_in');
          if (!lost && !unsure) holdScreen(false);
          throw caught;
        }
        setUnsure(false);
        holdScreen(false);
        if (!isCode(caught, 'UNAUTHORIZED')) throw caught;
        setError(
          'That code did not work, or more than 10 minutes passed since you signed in by email. Check the code, or sign out and sign in again.',
        );
      }
    });
  };
  const copyKey = () => {
    if (!navigator.clipboard) {
      setError('Could not copy the key. Select and copy it yourself.');
      return;
    }
    setError(undefined);
    void navigator.clipboard
      .writeText(key)
      .then(() => setCopied(true))
      .catch(() => setError('Could not copy the key. Select and copy it yourself.'));
  };

  return (
    <form onSubmit={turnOn} className="flex flex-col gap-4">
      <h2 className="text-heading">Set up two-step sign-in</h2>
      <p>Step 1 of 2. Scan this with an authenticator app, then enter the code it shows.</p>
      <QrDisplay value={setup.totpURI} label="Code for your authenticator app" />
      <p className="text-center font-mono break-all">{key}</p>
      <Button look="quiet" onClick={copyKey}>
        {copied ? 'Copied' : 'Copy key'}
      </Button>
      <Field
        label="6-digit code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        required
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <Failure>{error}</Failure>
      <Button type="submit" block busy={busy}>
        Turn on
      </Button>
      {unsure && !busy && (
        <Button look="quiet" onClick={onStop}>
          Stop for now
        </Button>
      )}
    </form>
  );
}

function CodeForm({
  title,
  note,
  action,
  wrong,
  lost,
  work,
  onStop,
  stop,
}: {
  title: string;
  note: string;
  action: string;
  wrong: string;
  lost: string;
  work: (code: string) => Promise<void>;
  onStop: () => void;
  stop: string;
}) {
  const [code, setCode] = useState('');
  const { busy, error, send, setError } = useSend();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(async () => {
      try {
        await work(code);
      } catch (caught) {
        setCode('');
        if (isCode(caught, 'UNAUTHORIZED')) return setError(wrong);
        if (isNoAnswer(caught)) return setError(lost);
        throw caught;
      }
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <h2 className="text-heading">{title}</h2>
      <p>{note}</p>
      <Field
        label="6-digit code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        required
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <Failure>{error}</Failure>
      <Button type="submit" block busy={busy}>
        {action}
      </Button>
      <Button look="quiet" onClick={onStop}>
        {stop}
      </Button>
    </form>
  );
}

/** For someone who never saved their codes, or lost them. */
function Renew({
  onDone,
  onStop,
}: {
  onDone: (codes: readonly string[]) => void;
  onStop: () => void;
}) {
  return (
    <CodeForm
      title="Make new recovery codes"
      note="Enter the code your authenticator app shows. Your old recovery codes stop working."
      action="Make new codes"
      wrong="That code did not work. Each code works once, so wait for the next one."
      lost="No answer came, so your old codes may have stopped working. Enter the next code to make new ones."
      stop="Cancel"
      onStop={onStop}
      work={async (code) => {
        holdScreen(true);
        try {
          const { recoveryCodes } = await timed<{ recoveryCodes: string[] }>(
            '/api/auth/two-factor/recovery-codes',
            { method: 'POST', body: { code }, quiet: true },
          );
          onDone(recoveryCodes);
        } catch (caught) {
          holdScreen(false);
          throw caught;
        }
      }}
    />
  );
}

/** Two-step is on and the codes are saved, but the new sign-in never arrived here. */
function SecondStep({ onDone }: { onDone: () => void }) {
  return (
    <CodeForm
      title="Enter your code once more"
      note="The connection dropped while two-step sign-in was turned on. Enter the code your authenticator app shows now to stay signed in."
      action="Stay signed in"
      wrong="That code did not work. Each code works once, so wait for the next one."
      lost="No connection. Try again when the internet is back."
      stop="Sign in by email again"
      onStop={onDone}
      work={async (code) => {
        await timed('/api/auth/two-factor/verify-totp', {
          method: 'POST',
          body: { code },
          quiet: true,
        });
        onDone();
      }}
    />
  );
}

/** Step 2: the codes for a lost phone, shown this once. */
function Codes({
  codes,
  renewed,
  onDone,
}: {
  codes: readonly string[];
  renewed: boolean;
  onDone: () => void;
}) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string>();
  const text = codes.join('\n');
  const download = () => {
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/plain' }));
    link.href = url;
    link.download = 'recovery-codes.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const copyCodes = () => {
    if (!navigator.clipboard) {
      setCopyError('Could not copy the codes. Select and copy them, or download them.');
      return;
    }
    setCopyError(undefined);
    void navigator.clipboard
      .writeText(text)
      .then(() => setCopied(true))
      .catch(() =>
        setCopyError('Could not copy the codes. Select and copy them, or download them.'),
      );
  };

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-heading">Save your recovery codes</h2>
      <p>
        {renewed ? 'Your old codes no longer work.' : 'Step 2 of 2. Two-step sign-in is on.'} If you
        lose your phone, one of these signs you in. They are not shown again.
      </p>
      <ul
        aria-label="Recovery codes"
        className="grid gap-2 rounded-md border border-outline-variant bg-surface-bright p-4 font-mono sm:grid-cols-2"
      >
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button look="secondary" block onClick={download}>
          Download codes
        </Button>
        <Button look="secondary" block onClick={copyCodes}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <Failure>{copyError}</Failure>
      <Checkbox label="I have saved these codes" checked={saved} onChange={setSaved} />
      <Button block disabled={!saved} onClick={onDone}>
        Done
      </Button>
    </div>
  );
}
