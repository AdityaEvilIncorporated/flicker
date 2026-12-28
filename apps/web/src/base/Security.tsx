import { callServer, useServer } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, Dialog, Field, QrDisplay } from '@flicker/ui';
import { useState, type FormEvent } from 'react';
import { isCode } from './sign-in';
import { Failure, LIST, LinkRow, Page, ROW, RowText, useSend, Waiting } from './parts';

interface Setup {
  totpURI: string;
  recoveryCodes: string[];
}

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
    <Page>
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
  const [setup, setSetup] = useState<Setup>();
  const [confirmed, setConfirmed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const sending = useSend();

  if (setup && !confirmed) {
    return <Confirm setup={setup} onDone={() => setConfirmed(true)} />;
  }
  if (setup) {
    return (
      <Codes
        codes={setup.recoveryCodes}
        onDone={() => {
          setSetup(undefined);
          onSettingUp(false);
          reload();
        }}
      />
    );
  }
  if (!data) return <Waiting error={error} retry={reload} />;

  const start = () =>
    void sending.send(async () => {
      try {
        const answer = await callServer<Setup>('/api/auth/two-factor/setup', {
          method: 'POST',
          body: {},
          quiet: true,
        });
        setConfirmed(false);
        setSetup(answer);
        onSettingUp(true);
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

/** Step 1: put the key into an authenticator app and prove that it works. */
function Confirm({ setup, onDone }: { setup: Setup; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const { busy, error, send, setError } = useSend();
  const key = new URL(setup.totpURI).searchParams.get('secret') ?? '';

  const turnOn = (event: FormEvent) => {
    event.preventDefault();
    void send(async () => {
      try {
        await callServer('/api/auth/two-factor/confirm', {
          method: 'POST',
          body: { code },
          quiet: true,
        });
        onDone();
      } catch (caught) {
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
    </form>
  );
}

/** Step 2: the codes for a lost phone, shown this once. */
function Codes({ codes, onDone }: { codes: readonly string[]; onDone: () => void }) {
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
        Step 2 of 2. Two-step sign-in is on. If you lose your phone, one of these signs you in. They
        are not shown again.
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
