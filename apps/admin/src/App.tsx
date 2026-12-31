import type { SitePage } from '@flicker/schemas';
import { AppShell, Button, ErrorState, NoInternet, ServerDown, type NavItem } from '@flicker/ui';
import { House, Inbox, LogOut, Store, Tag, Users } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLoad, whenSignedOut, wordsFor } from './api';
import { Health } from './pages/Health';
import { Home } from './pages/Home';
import { Messages } from './pages/Messages';
import { Prices } from './pages/Prices';
import { Request, Requests } from './pages/Requests';
import { Restaurant } from './pages/Restaurant';
import { Restaurants } from './pages/Restaurants';
import { Site, type Draft } from './pages/Site';
import { Member, Team } from './pages/Team';
import { Ways } from './pages/Ways';
import { useRoute } from './route';
import { SignIn, useSignIn, Waiting } from './SignIn';
import type { Me } from './types';

export function App() {
  const { state, check, signOut } = useSignIn();
  const out = useRef(signOut);
  useEffect(() => {
    out.current = signOut;
  });
  useEffect(() => {
    whenSignedOut(() => void out.current('Your sign-in has ended. Sign in again.'));
  }, []);

  if (state.at === 'loading') return <Waiting />;
  if (state.at === 'failed') {
    return (
      <main className="p-4">
        {state.why === 'no_internet' ? (
          <NoInternet onRetry={check}>
            The admin panel needs a connection. Check the Wi-Fi or mobile data.
          </NoInternet>
        ) : (
          <ServerDown onCheck={check} />
        )}
      </main>
    );
  }
  if (state.at === 'out') {
    return (
      <SignIn
        key={state.pending ?? 'new'}
        pending={state.pending}
        notice={state.notice}
        onDone={check}
        onRestart={() => void signOut()}
      />
    );
  }
  return <Panel onSignOut={() => void signOut()} />;
}

type Page = { title: string; under: string; body: ReactNode };

/** Which page an address shows. The server checks every right again. */
function pageFor(
  [first = '', second, third]: string[],
  me: Me,
  drafts: Map<SitePage, Draft>,
): Page | undefined {
  const boss = me.level === 'superadmin';
  const mayApprove = boss || me.mayApprove;
  if (first === '') return { title: 'Home', under: '', body: <Home me={me} /> };
  if (first === 'requests' && mayApprove) {
    return second === undefined
      ? { title: 'Requests', under: first, body: <Requests /> }
      : { title: 'Request', under: first, body: <Request key={second} id={second} me={me} /> };
  }
  if (first === 'messages' && mayApprove) {
    return { title: 'Messages', under: '', body: <Messages /> };
  }
  if (first === 'restaurants') {
    return second === undefined
      ? { title: 'Restaurants', under: first, body: <Restaurants /> }
      : {
          title: 'Restaurant',
          under: first,
          body: <Restaurant key={second} id={second} tab={third} me={me} />,
        };
  }
  if (first === 'prices') return { title: 'Price list', under: first, body: <Prices me={me} /> };
  if (first === 'health') return { title: 'Health', under: '', body: <Health /> };
  if (first === 'ways' && boss) return { title: 'Ways to pay', under: '', body: <Ways /> };
  if (first === 'site' && boss) {
    return { title: 'Site pages', under: '', body: <Site page={second} drafts={drafts} /> };
  }
  if (first === 'team' && boss) {
    return second === undefined
      ? { title: 'Team', under: first, body: <Team /> }
      : { title: 'Team member', under: first, body: <Member key={second} id={second} /> };
  }
  return undefined;
}

function Panel({ onSignOut }: { onSignOut: () => void }) {
  const me = useLoad<Me>('me');
  const route = useRoute();
  const address = route.join('/');
  useEffect(() => {
    // Without the braces React would take what newer browsers return here for a clean-up.
    window.scrollTo(0, 0);
  }, [address]);

  const signOutButton = (
    <Button look="quiet" icon={<LogOut aria-hidden className="size-5" />} onClick={onSignOut}>
      Sign out
    </Button>
  );
  if (me.data === undefined) {
    if (me.error === undefined) return <Waiting />;
    return (
      <main className="p-4">
        <ErrorState
          title="You cannot open the admin panel"
          action={
            <>
              <Button onClick={me.reload}>Try again</Button>
              {signOutButton}
            </>
          }
        >
          {wordsFor(me.error)}
        </ErrorState>
      </main>
    );
  }

  // Keying by userId ensures unpublished drafts clear on sign-out or account switch.
  return (
    <PanelBody key={me.data.userId} me={me.data} route={route} signOutButton={signOutButton} />
  );
}

function PanelBody({
  me,
  route,
  signOutButton,
}: {
  me: Me;
  route: string[];
  signOutButton: ReactNode;
}) {
  const [drafts] = useState(() => new Map<SitePage, Draft>());
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (drafts.size > 0) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [drafts]);

  const page = pageFor(route, me, drafts);
  const title = page?.title ?? 'Not found';
  useEffect(() => {
    document.title = `${title} · Admin`;
  }, [title]);

  const boss = me.level === 'superadmin';
  const icon = 'size-5';
  const nav: NavItem[] = [
    { label: 'Home', href: '#/', icon: <House aria-hidden className={icon} /> },
    ...(boss || me.mayApprove
      ? [{ label: 'Requests', href: '#/requests', icon: <Inbox aria-hidden className={icon} /> }]
      : []),
    { label: 'Restaurants', href: '#/restaurants', icon: <Store aria-hidden className={icon} /> },
    { label: 'Prices', href: '#/prices', icon: <Tag aria-hidden className={icon} /> },
    ...(boss
      ? [{ label: 'Team', href: '#/team', icon: <Users aria-hidden className={icon} /> }]
      : []),
  ].map((item) => ({ ...item, current: page !== undefined && item.href === `#/${page.under}` }));

  return (
    <AppShell
      title={title}
      subtitle={`${me.name}, ${boss ? 'superadmin' : 'admin'}`}
      status={signOutButton}
      nav={nav}
    >
      {page?.body ?? (
        <ErrorState title="Not found" action={<a href="#/">Go to Home</a>}>
          This page does not exist, or is not yours to see.
        </ErrorState>
      )}
    </AppShell>
  );
}
