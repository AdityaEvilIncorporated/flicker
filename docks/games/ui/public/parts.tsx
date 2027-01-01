import { useServer } from '@flicker/dock-sdk/ui';
import { Button, Empty, ErrorState, Loading, QrDisplay } from '@flicker/ui';
import { useEffect, type ReactNode } from 'react';
import { codeText } from '../words';

/** One of the guest's pages, by what follows its name in the address: the restaurant's code and its own. */
export function Page<T extends { readonly restaurant: string }>({
  rest,
  kind,
  children,
}: {
  rest: string;
  kind: 'cards' | 'guests' | 'invites';
  children: (data: T, code: string, place: string) => ReactNode;
}) {
  const [place = '', code = ''] = rest.split('/');
  const path = `/api/public/${encodeURIComponent(place)}/docks/games/${kind}/${encodeURIComponent(code)}`;
  const { data, error, reload } = useServer<T>(path);
  useEffect(() => {
    if (data) document.title = data.restaurant;
  }, [data]);
  // Back from another app, or the phone was locked: a prize may be handed over by now.
  useEffect(() => {
    const look = () => document.visibilityState === 'visible' && reload({ background: true });
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [reload]);
  if (error?.status === 404) {
    return <Empty title="This page is not here">Ask at the counter.</Empty>;
  }
  if (error?.status === 403) {
    return <Empty title="There are no games here now">Ask at the counter.</Empty>;
  }
  if (!data) {
    return error ? (
      <ErrorState
        title="Could not load this page"
        action={<Button onClick={() => reload()}>Try again</Button>}
      >
        Check your internet, then try again.
      </ErrorState>
    ) : (
      <Loading />
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <h1 className="break-words text-title">{data.restaurant}</h1>
      {children(data, code, place)}
    </div>
  );
}

/** For the counter: the address of this page, and its code for a till without a camera. */
export function ShowCode({
  code,
  label,
  children,
}: {
  code: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className="flex flex-col gap-3">
      <p>{children}</p>
      <QrDisplay value={window.location.href} label={label} />
      <p className="text-center text-body-lg">{codeText(code)}</p>
    </section>
  );
}

const KEY = 'flicker.scratched';
function scratchedCodes(): string[] {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}
/** Whether this phone has scratched the card already. */
export const wasScratched = (code: string): boolean => scratchedCodes().includes(code);
export function keepScratched(code: string): void {
  try {
    const kept = [code, ...scratchedCodes().filter((k) => k !== code)].slice(0, 50);
    window.localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // Without it the card can be scratched again, with the same result.
  }
}
