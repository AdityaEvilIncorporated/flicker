import { useCallback, useEffect, useRef, useState } from 'react';

/** What the server answered instead of doing it. `OFFLINE` is ours: there was no answer. */
export class ServerError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const WORDS: Record<string, string> = {
  OFFLINE: 'No connection. Try again.',
  RATE_LIMITED: 'Too many tries. Wait a few minutes.',
  FORBIDDEN: 'You are not allowed to do this.',
  NOT_FOUND: 'This is not there, or not yours to see.',
  CONFLICT: 'This is already in use.',
  CHANGED_MEANWHILE: 'Someone else changed this in the meantime. Load the page again.',
  SETUP_PAID: 'The setup cost is already paid, so it cannot be raised or go below what was paid.',
  PRICE_NOT_ALLOWED: 'This price is outside your limit.',
  TRIAL_NOT_ALLOWED: 'This trial is outside your limit.',
  LAST_SUPERADMIN: 'At least one superadmin with two-step sign-in must stay.',
  REFERENCE_USED: 'This UPI reference is already recorded for this restaurant.',
  OPEN_WORK: 'There is unfinished work you have not seen yet. Look again.',
  OPEN_WORK_UNREADABLE: 'The unfinished work could not be read, so nothing was removed.',
  PAYMENTS_UNAVAILABLE: 'The server has no keys for the payment service.',
  VALIDATION_FAILED: 'Something is missing or not right. Check what you entered.',
};
export const wordsFor = (error: unknown) =>
  (error instanceof ServerError && WORDS[error.code]) || 'Something went wrong. Try again.';

let onSignedOut = () => {};
/** Called when the server no longer knows this sign-in. */
export function whenSignedOut(run: () => void): void {
  onSignedOut = run;
}

export async function send<T>(
  method: 'GET' | 'POST',
  path: string,
  body?: object,
  changeId?: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: {
        ...(changeId !== undefined ? { 'X-Record-Id': changeId } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new ServerError('OFFLINE');
  }
  const answer = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
  if (res.ok) return answer as T;
  if (res.status === 401 && path.startsWith('admin/')) onSignedOut();
  throw new ServerError(answer.error?.code ?? 'UNKNOWN');
}

export type Loaded<T> = {
  data: T | undefined;
  error: unknown;
  reload: () => void;
};

/** Loads a page's data, and again after `reload`. The old data stays until the new is there. */
export function useLoad<T>(path: string): Loaded<T> {
  const [state, setState] = useState<{ path: string; data?: T; error?: unknown }>({ path });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let gone = false;
    send<T>('GET', `admin/${path}`).then(
      (data) => !gone && setState({ path, data }),
      (error: unknown) => !gone && setState({ path, error }),
    );
    return () => {
      gone = true;
    };
  }, [path, round]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  const current = state.path === path ? state : { path };
  return { data: current.data, error: current.error, reload };
}

/**
 * Sends one change. If no answer came, trying the same again keeps its id, so the server does it
 * once. A rejected promise has the reason in it.
 */
export function useChange() {
  const [busy, setBusy] = useState(false);
  const unanswered = useRef<{ key: string; id: string } | null>(null);
  const run = useCallback(async (path: string, body?: object, ownId?: string) => {
    const key = JSON.stringify([path, body]);
    const id =
      ownId ??
      (unanswered.current?.key === key ? unanswered.current.id : undefined) ??
      crypto.randomUUID();
    setBusy(true);
    try {
      await send('POST', `admin/${path}`, body, id);
      unanswered.current = null;
      return id;
    } catch (error) {
      const lost = error instanceof ServerError && error.code === 'OFFLINE';
      unanswered.current = lost ? { key, id } : null;
      throw error;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, run };
}
