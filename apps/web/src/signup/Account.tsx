import { ServerError } from '@flicker/dock-sdk/ui';
import { Button, Field } from '@flicker/ui';
import { useState } from 'react';
import { call, wordsFor } from './api';
import { Form, Page, Problem, useAction } from './parts';
import { go, goBack, goInstead, keep, kept, type Step } from './steps';

interface Typed {
  readonly email: string;
  /** The address the last code went to. */
  readonly sentTo: string;
}

const wrongCode = (e: unknown) =>
  e instanceof ServerError && ['UNAUTHORIZED', 'VALIDATION_FAILED'].includes(e.code)
    ? 'That code is not right, or it is too old.'
    : wordsFor(e);

/** An account is an email address: a code sent to it signs in. There is no password. */
export function Account({ step: at, onDone }: { step: Step; onDone: () => void }) {
  const [{ email, sentTo }, setTyped] = useState<Typed>(() => ({
    email: '',
    sentTo: '',
    ...kept<Typed>('account'),
  }));
  const type = (next: Typed) => {
    setTyped(next);
    keep('account', next);
  };
  // No code was sent from this tab, so there is none to enter.
  const step = sentTo ? at : '';
  const [code, setCode] = useState('');
  const { busy, error, run } = useAction();

  const send = () =>
    run(async () => {
      await call('auth/signup/send', { method: 'POST', body: { email } });
      setCode('');
      type({ email, sentTo: email });
      go('code');
    });
  const verify = () =>
    run(async () => {
      if (step === 'authenticator') {
        await call('auth/two-factor/verify-totp', { method: 'POST', body: { code } });
        return onDone();
      }
      const answer = await call<{ status: string }>('auth/signup/verify', {
        method: 'POST',
        body: { email: sentTo, otp: code },
      });
      if (answer.status === 'signed_in') return onDone();
      setCode('');
      if (answer.status === 'two_factor_setup_required') {
        goInstead('admin');
        return;
      }
      goInstead('authenticator');
    }, wrongCode);

  if (step === 'admin') {
    return (
      <Page
        title="Set up your authenticator first"
        lead="This is an admin account. Finish setting up two-factor sign-in in the admin panel."
      >
        <Button look="quiet" onClick={() => goBack('')}>
          Use another address
        </Button>
      </Page>
    );
  }

  if (step !== 'code' && step !== 'authenticator') {
    return (
      <Page
        step="Step 1 of 5 · Account"
        title="Create your account"
        onBack={() => {
          window.location.hash = '#/';
        }}
        lead="We send a code to your email address. There is no password to remember."
      >
        <Form submit="Send code" busy={busy} onSubmit={send}>
          <Field
            label="Email address"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => type({ email: e.target.value, sentTo })}
          />
          <Problem>{error}</Problem>
        </Form>
        {sentTo !== '' && sentTo === email && (
          <Button look="quiet" onClick={() => go('code')}>
            I have a code
          </Button>
        )}
        <p className="text-caption text-on-surface-variant">
          Already asked for your restaurant? The same code takes you to the answer.
        </p>
      </Page>
    );
  }
  return (
    <Page
      onBack={() => goBack('')}
      title={step === 'code' ? 'Enter the code' : 'Enter your authenticator code'}
      lead={step === 'code' ? `Sent to ${sentTo}. It works for 5 minutes.` : undefined}
    >
      <Form submit="Continue" busy={busy} disabled={code.length !== 6} onSubmit={verify}>
        <Field
          label="6-digit code"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
        />
        <Problem>{error}</Problem>
      </Form>
      {step === 'code' && (
        <Button look="quiet" onClick={() => goBack('')}>
          Use another address or send again
        </Button>
      )}
    </Page>
  );
}
