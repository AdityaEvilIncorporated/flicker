import { ServerError } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading } from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import { endSetup } from '../setup/preparing';
import { Account } from './Account';
import { call, wordsFor, type Signup as State } from './api';
import { Approved } from './Approved';
import { Ask } from './Ask';
import { Page, Problem } from './parts';
import { Waiting } from './Waiting';

type Loaded =
  | { kind: 'loading' }
  | { kind: 'signed_out' }
  | { kind: 'failed'; words: string }
  | { kind: 'ready'; state: State };

/** `#signup`: from an email address to an open restaurant. */
export default function Signup() {
  const [loaded, setLoaded] = useState<Loaded>(() => {
    // Every call from here is about the request itself.
    endSetup();
    return { kind: 'loading' };
  });
  const [again, setAgain] = useState(false);
  const [lost, setLost] = useState<string>();

  const fetchState = useCallback((background: boolean) => {
    if (!background) setLost(undefined);
    call<State>('signup').then(
      (state) => {
        setLost(undefined);
        setLoaded({ kind: 'ready', state });
      },
      (e: unknown) => {
        if (e instanceof ServerError && e.code === 'UNAUTHORIZED') {
          setLoaded({ kind: 'signed_out' });
          return;
        }
        if (!background) setLost(wordsFor(e));
        setLoaded((now) => {
          // A filled-in form stays through a lost connection. So do the sign-in steps when nobody
          // asked for this load; after a code is accepted they are used up, so say it failed.
          if (now.kind === 'ready' || (background && now.kind === 'signed_out')) return now;
          return { kind: 'failed', words: wordsFor(e) };
        });
      },
    );
  }, []);
  const load = useCallback(() => fetchState(false), [fetchState]);
  useEffect(() => {
    load();
    // Coming back to the page is how most people look for the answer.
    const look = () => document.visibilityState === 'visible' && fetchState(true);
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [load, fetchState]);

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
      {lost && (
        <div className="mx-auto w-full max-w-md px-4 pb-4">
          <Problem>{lost}</Problem>
        </div>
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
