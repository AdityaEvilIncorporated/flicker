import { callServer } from '@flicker/dock-sdk/ui';
import { Button, Field, TableDrawing } from '@flicker/ui';
import { useState, type FormEvent } from 'react';
import { isCode } from './sign-in';
import { Failure, LIST, ROW, useSend } from './parts';
import { goToSignup, hasNoRestaurantYet, needsSetup } from './signup';

interface Restaurant {
  id: string;
  name: string;
}
interface Answer {
  status: 'signed_in' | 'two_factor_required' | 'two_factor_setup_required';
  tenants?: Restaurant[];
}

type Step = 'email' | 'code' | 'two_step' | 'recovery' | 'restaurant' | 'admin';

const post = <T,>(path: string, body: unknown) =>
  callServer<T>(path, { method: 'POST', body, quiet: true, signInStep: true });

/** The owner's sign-in: a code by email, then the authenticator if it is on. */
export default function EmailSignIn({
  onSignedIn,
  offerSignup,
}: {
  onSignedIn: () => Promise<unknown>;
  /** Not on a shared device, where nobody signs up. */
  offerSignup?: boolean;
}) {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const { busy, error, send, setError } = useSend();

  const go = (next: Step) => {
    setCode('');
    setError(undefined);
    setStep(next);
  };

  const choose = async (tenantId: string) => {
    await post('/api/auth/select-tenant', { tenantId });
    if (offerSignup && (await needsSetup())) return goToSignup();
    await onSignedIn();
  };

  const after = async ({ status, tenants = [] }: Answer) => {
    if (status === 'two_factor_required') return go('two_step');
    if (status === 'two_factor_setup_required') return go('admin');
    if (offerSignup && (await hasNoRestaurantYet(tenants.length))) return goToSignup();
    const [only, more] = tenants;
    if (only && !more) return choose(only.id);
    setRestaurants(tenants);
    go('restaurant');
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(async () => {
      if (step === 'email') {
        await post('/api/auth/email-otp/send', { email });
        return go('code');
      }
      let answer: Answer;
      try {
        answer =
          step === 'code'
            ? await post<Answer>('/api/auth/email-otp/verify', { email, otp: code })
            : await post<Answer>(
                `/api/auth/two-factor/${step === 'two_step' ? 'verify-totp' : 'recover'}`,
                { code },
              );
      } catch (caught) {
        // Says only that the code was wrong: whether an account exists is never shown.
        if (!isCode(caught, 'UNAUTHORIZED') && !isCode(caught, 'VALIDATION_FAILED')) throw caught;
        return setError('That code did not work. Check it and try again.');
      }
      await after(answer);
    });
  };

  if (step === 'admin') {
    return (
      <div className="mx-auto flex max-w-sm flex-col gap-4">
        <p>This account cannot be used here. Use the admin panel.</p>
        <Button look="quiet" onClick={() => go('email')}>
          Start again
        </Button>
      </div>
    );
  }
  if (step === 'restaurant') {
    return (
      <div className="mx-auto flex max-w-sm flex-col gap-3">
        <h2 className="text-heading">Choose a restaurant</h2>
        {restaurants.length === 0 && <p>No restaurant is linked to this email.</p>}
        <ul className={LIST}>
          {restaurants.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                className={ROW}
                disabled={busy}
                onClick={() => void send(() => choose(r.id))}
              >
                {r.name}
              </button>
            </li>
          ))}
        </ul>
        <Failure>{error}</Failure>
      </div>
    );
  }

  const title = {
    email: offerSignup ? 'Sign in to your restaurant' : 'Sign in',
    code: 'Check your email',
    two_step: 'Enter your code',
    recovery: 'Use a recovery code',
  }[step];
  const note = {
    email: 'We email you a code. There is no password.',
    code: 'Enter the 6-digit code we sent, if this email has an account.',
    two_step: 'The 6-digit code from your authenticator app.',
    recovery: 'One of the codes you saved. This turns two-step sign-in off.',
  }[step];

  const form = (
    <form onSubmit={submit} className="mx-auto flex w-full max-w-sm flex-col gap-4">
      <div>
        <h2 className="text-headline">{title}</h2>
        <p className="text-on-surface-variant">{note}</p>
      </div>
      {step === 'email' ? (
        <Field
          key="email"
          label="Your email address"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      ) : (
        <Field
          key={step}
          label={step === 'recovery' ? 'Recovery code' : '6-digit code'}
          autoFocus
          required
          autoComplete={step === 'recovery' ? 'off' : 'one-time-code'}
          inputMode={step === 'recovery' ? 'text' : 'numeric'}
          maxLength={step === 'recovery' ? 40 : 6}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      )}
      <Failure>{error}</Failure>
      <Button type="submit" block busy={busy}>
        {step === 'email' ? 'Email me a code' : 'Sign in'}
      </Button>
      {step === 'two_step' && (
        <Button look="quiet" onClick={() => go('recovery')}>
          Use a recovery code
        </Button>
      )}
      {offerSignup && step === 'email' && (
        <section
          aria-labelledby="new-here"
          className="mt-4 flex flex-col gap-3 border-t border-outline-variant pt-6"
        >
          <div>
            <h3 id="new-here" className="text-title">
              New here?
            </h3>
            <p className="text-on-surface-variant">
              Tell us about your place. Keep your FSSAI licence at hand.
            </p>
          </div>
          <a
            href="#signup"
            className="flex min-h-touch items-center justify-center rounded border border-outline bg-surface-bright px-4 text-label-lg"
          >
            Sign up your restaurant
          </a>
          <a
            href="#signup"
            className="flex min-h-touch items-center self-start underline underline-offset-4"
          >
            I have already asked
          </a>
        </section>
      )}
      {step !== 'email' && (
        <Button look="quiet" onClick={() => go('email')}>
          Start again
        </Button>
      )}
    </form>
  );
  if (!offerSignup) return form;
  return (
    <div className="grid items-center gap-8 lg:min-h-[70vh] lg:grid-cols-2">
      {form}
      <TableDrawing className="mx-auto hidden w-96 lg:block" />
    </div>
  );
}
