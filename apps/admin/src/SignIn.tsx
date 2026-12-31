import { Button, Checkbox, Field, Loading, QrDisplay } from '@flicker/ui';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { send, ServerError, wordsFor } from './api';

type Step = 'email' | 'code' | 'setup' | 'authenticator' | 'recovery';
type Answer = { status: string; user?: { accountKind: string } };

const stepFor = (status: string): Step =>
  status === 'two_factor_setup_required' ? 'setup' : 'authenticator';

const ALREADY_ON =
  'The connection dropped, but your authenticator is on. Enter the next code it shows.';

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="flex w-full max-w-sm flex-col gap-4 rounded-md border border-outline-variant bg-surface-bright p-5">
        <h1 className="text-heading">{title}</h1>
        {children}
      </div>
    </main>
  );
}

export type SignInProps = {
  /** Where an unfinished sign-in goes on, as the server told it. */
  pending: string | undefined;
  /** Why someone who was signed in sees this again. */
  notice: string | undefined;
  onDone: () => void;
  onRestart: () => void;
};

/** Email code, then the authenticator. Nobody gets in without the second step. */
export function SignIn({ pending, notice, onDone, onRestart }: SignInProps) {
  const [step, setStep] = useState<Step>(pending !== undefined ? stepFor(pending) : 'email');
  const [email, setEmail] = useState('');
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const go = (next: Step, why?: string) => {
    setStep(next);
    setTyped('');
    setError(why);
  };
  const submit = (path: string, body: object, wrong: string, then: (answer: Answer) => void) => {
    setBusy(true);
    setError(undefined);
    send<Answer>('POST', `auth/${path}`, body)
      .then(then, (e: unknown) => {
        const isWrong =
          e instanceof ServerError && ['UNAUTHORIZED', 'VALIDATION_FAILED'].includes(e.code);
        setError(isWrong ? wrong : wordsFor(e));
      })
      .finally(() => setBusy(false));
  };
  const next = (answer: Answer) =>
    answer.status === 'signed_in' ? onDone() : go(stepFor(answer.status));
  const onSubmit = (run: () => void) => (e: FormEvent) => {
    e.preventDefault();
    run();
  };
  const digits = (value: string) => setTyped(value.replace(/\D/g, '').slice(0, 6));

  if (step === 'email') {
    return (
      <Card title="Admin sign-in">
        {notice && <p role="status">{notice}</p>}
        <form
          className="flex flex-col gap-4"
          onSubmit={onSubmit(() =>
            submit('email-otp/send', { email }, 'This is not an email address.', () => go('code')),
          )}
        >
          <Field
            label="Email"
            type="email"
            autoComplete="email"
            required
            value={email}
            error={error}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Button type="submit" busy={busy} block>
            Send code
          </Button>
        </form>
      </Card>
    );
  }

  if (step === 'code') {
    return (
      <Card title="Enter the code">
        <p>If {email} is on the team, a code is on its way.</p>
        <form
          className="flex flex-col gap-4"
          onSubmit={onSubmit(() =>
            submit(
              'email-otp/verify',
              { email, otp: typed },
              'This code is wrong or too old.',
              next,
            ),
          )}
        >
          <Field
            key="code"
            label="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
            value={typed}
            error={error}
            onChange={(e) => digits(e.target.value)}
          />
          <Button type="submit" busy={busy} disabled={typed.length !== 6} block>
            Go on
          </Button>
          <Button look="quiet" onClick={() => go('email')} block>
            Use another email
          </Button>
        </form>
      </Card>
    );
  }

  if (step === 'setup') {
    return (
      <Setup onDone={onDone} onRestart={onRestart} onLost={() => go('authenticator', ALREADY_ON)} />
    );
  }

  const recovery = step === 'recovery';
  return (
    <Card title={recovery ? 'Use a recovery code' : 'Enter your authenticator code'}>
      {recovery && <p>This turns your old authenticator off. You then set up a new one.</p>}
      <form
        className="flex flex-col gap-4"
        onSubmit={onSubmit(() =>
          submit(
            recovery ? 'two-factor/recover' : 'two-factor/verify-totp',
            { code: typed },
            recovery
              ? 'This code is wrong or was used.'
              : 'This code is wrong. Wait for the next one.',
            next,
          ),
        )}
      >
        <Field
          key={step}
          label={recovery ? 'Recovery code' : '6-digit code'}
          inputMode={recovery ? 'text' : 'numeric'}
          autoComplete={recovery ? 'off' : 'one-time-code'}
          autoFocus
          required
          value={typed}
          error={error}
          onChange={(e) => (recovery ? setTyped(e.target.value) : digits(e.target.value))}
        />
        <Button type="submit" busy={busy} disabled={typed.length < 6} block>
          Sign in
        </Button>
        <Button look="quiet" onClick={() => go(recovery ? 'authenticator' : 'recovery')} block>
          {recovery ? 'Use the authenticator' : 'I lost my authenticator'}
        </Button>
        <Button look="quiet" onClick={onRestart} block>
          Start again
        </Button>
      </form>
    </Card>
  );
}

function Setup({
  onDone,
  onRestart,
  onLost,
}: Pick<SignInProps, 'onDone' | 'onRestart'> & {
  /** It was turned on, but the answer with the new sign-in never arrived. */
  onLost: () => void;
}) {
  const [codes, setCodes] = useState<{ totpURI: string; recoveryCodes: string[] }>();
  const [failed, setFailed] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  // Each request makes a new secret, so it is asked for by a tap and not by the page itself.
  const start = () => {
    setBusy(true);
    send<{ totpURI: string; recoveryCodes: string[] }>('POST', 'auth/two-factor/setup')
      .then(setCodes, setFailed)
      .finally(() => setBusy(false));
  };

  if (failed !== undefined) {
    return (
      <Card title="Sign in once more">
        <p role="alert">
          {failed instanceof ServerError && failed.code === 'UNAUTHORIZED'
            ? 'An authenticator can be set up only in the first minutes after signing in.'
            : wordsFor(failed)}
        </p>
        <Button onClick={onRestart} block>
          Start again
        </Button>
      </Card>
    );
  }
  if (codes === undefined) {
    return (
      <Card title="Set up your authenticator">
        <p>
          The admin panel needs a second step. You need an authenticator app on your phone, and a
          place to keep eight recovery codes.
        </p>
        <Button busy={busy} onClick={start} block>
          Show the QR code
        </Button>
      </Card>
    );
  }
  const secret = new URL(codes.totpURI).searchParams.get('secret') ?? '';
  return (
    <Card title="Set up your authenticator">
      <p>1. Scan this with the authenticator app.</p>
      <QrDisplay value={codes.totpURI} label="QR code for the authenticator app" />
      <details>
        <summary className="min-h-touch content-center text-label-lg text-primary">
          Type it in instead
        </summary>
        <p className="font-mono wrap-anywhere">{secret.replace(/(.{4})(?=.)/g, '$1 ')}</p>
      </details>
      <p>2. Write these recovery codes down. Each works once, and they are not shown again.</p>
      <ul className="grid gap-1 rounded-md bg-surface-mid p-3 font-mono sm:grid-cols-2 sm:text-label">
        {codes.recoveryCodes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <Checkbox label="I have saved the recovery codes" checked={saved} onChange={setSaved} />
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(undefined);
          send('POST', 'auth/two-factor/confirm', { code: typed })
            .then(onDone, async (err: unknown) => {
              const code = err instanceof ServerError ? err.code : '';
              if (code === 'UNAUTHORIZED') {
                return setError('This code is wrong. Wait for the next one.');
              }
              // No answer, or refused because an earlier answer was lost: it may be on already.
              if (code === 'OFFLINE' || code === 'FORBIDDEN' || code === 'UNKNOWN') {
                const now = await send<Answer>('GET', 'auth/session').catch(() => undefined);
                if (now?.status === 'signed_in') return onDone();
                if (now?.status === 'two_factor_required') return onLost();
              }
              setError(wordsFor(err));
            })
            .finally(() => setBusy(false));
        }}
      >
        <Field
          label="3. Code from the app"
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          value={typed}
          error={error}
          onChange={(e) => setTyped(e.target.value.replace(/\D/g, '').slice(0, 6))}
        />
        <Button type="submit" busy={busy} disabled={!saved || typed.length !== 6} block>
          Turn it on
        </Button>
      </form>
    </Card>
  );
}

/** Finds out who is here before anything else is shown. */
export function useSignIn() {
  type State =
    | { at: 'loading' }
    | { at: 'failed'; why: 'no_internet' | 'server_down' }
    | { at: 'in' }
    | { at: 'out'; pending: string | undefined; notice: string | undefined };
  const [state, setState] = useState<State>({ at: 'loading' });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let gone = false;
    send<Answer>('GET', 'auth/session').then(
      ({ status }) => {
        if (gone) return;
        if (status === 'signed_in') setState({ at: 'in' });
        else setState({ at: 'out', pending: status, notice: undefined });
      },
      (e: unknown) => {
        if (gone) return;
        const out = e instanceof ServerError && e.code === 'UNAUTHORIZED';
        if (out) return setState({ at: 'out', pending: undefined, notice: undefined });
        const lost = e instanceof ServerError && e.code === 'OFFLINE';
        setState({ at: 'failed', why: lost ? 'no_internet' : 'server_down' });
      },
    );
    return () => {
      gone = true;
    };
  }, [round]);
  const check = () => {
    setState({ at: 'loading' });
    setRound((n) => n + 1);
  };
  /** Also ends the half-finished or too old sign-in on the server. */
  const signOut = async (notice?: string) => {
    await send('POST', 'auth/sign-out').catch(() => undefined);
    setState({ at: 'out', pending: undefined, notice });
  };
  return { state, check, signOut };
}

export function Waiting() {
  return (
    <main className="mx-auto max-w-sm p-4">
      <Loading />
    </main>
  );
}
