import { ServerError } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading } from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import { Account } from './Account';
import { call, wordsFor, type Signup as State } from './api';
import { Approved } from './Approved';
import { Ask } from './Ask';
import { Page } from './parts';
import { Waiting } from './Waiting';

type Loaded =
  | { kind: 'loading' }
  | { kind: 'signed_out' }
  | { kind: 'failed'; words: string }
  | { kind: 'ready'; state: State };

/** `#signup`: from an email address to an open restaurant. */
export default function Signup() {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [again, setAgain] = useState(false);

  const load = useCallback(() => {
    call<State>('signup').then(
      (state) => setLoaded({ kind: 'ready', state }),
      (e: unknown) =>
        setLoaded((now) => {
          if (e instanceof ServerError && e.code === 'UNAUTHORIZED') return { kind: 'signed_out' };
          // What is showing stays: a code or a filled-in form must survive a lost connection.
          if (now.kind === 'ready' || now.kind === 'signed_out') return now;
          return { kind: 'failed', words: wordsFor(e) };
        }),
    );
  }, []);
  useEffect(() => {
    load();
    // Coming back to the page is how most people look for the answer.
    const look = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [load]);

  const signOut = () => {
    void call('auth/sign-out', { method: 'POST', body: {} }).then(load, load);
  };

  if (loaded.kind === 'loading') return <Loading />;
  if (loaded.kind === 'signed_out') return <Account onDone={load} />;
  if (loaded.kind === 'failed') {
    return (
      <Page title="Sign up">
        <ErrorState title="Could not load" action={<Button onClick={load}>Try again</Button>}>
          {loaded.words}
        </ErrorState>
        <Button look="quiet" onClick={signOut}>
          Sign out
        </Button>
      </Page>
    );
  }

  const { state } = loaded;
  const { restaurant } = state;
  return (
    <>
      {!restaurant || (restaurant.state === 'declined' && again && state.canAskAgain) ? (
        <Ask
          signup={state}
          onReload={load}
          onSent={() => {
            setAgain(false);
            load();
          }}
        />
      ) : restaurant.state === 'approved' ? (
        <Approved
          restaurant={restaurant}
          onDone={() => {
            window.location.hash = '';
          }}
        />
      ) : restaurant.state === 'declined' ? (
        <Page title="Request declined" lead={restaurant.name}>
          {restaurant.declineReason && (
            <p className="rounded-md border border-outline-variant bg-surface-bright p-3">
              {restaurant.declineReason}
            </p>
          )}
          {state.canAskAgain ? (
            <Button onClick={() => setAgain(true)} block>
              Ask again
            </Button>
          ) : (
            <p className="text-caption text-on-surface-variant">
              You have reached the maximum number of requests. Write to us if you need help.
            </p>
          )}
        </Page>
      ) : (
        <Waiting restaurant={restaurant} onChange={load} />
      )}
      <p className="pb-6 text-center text-caption text-on-surface-variant">
        {state.email} ·{' '}
        <button type="button" className="min-h-touch underline" onClick={signOut}>
          Sign out
        </button>
      </p>
    </>
  );
}
