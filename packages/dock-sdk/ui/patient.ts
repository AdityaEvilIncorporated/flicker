/** A longer wait than this is for people to decide, not for the page. */
const LONGEST_WAIT_S = 5;
const MORE_TRIES = 2;

/** Rejects as soon as `signal` stops, as `fetch` does. */
const pause = (ms: number, signal: AbortSignal | null | undefined) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });

/**
 * `fetch` that waits and tries again when the server says that it is busy: a 503 with a short
 * `Retry-After`. The same record id goes along, so nothing is saved twice. After two more tries the
 * caller gets the 503. Give it a body that can be read again, so no stream.
 */
export async function fetchPatiently(path: string, init: RequestInit = {}): Promise<Response> {
  for (let left = MORE_TRIES; ; left -= 1) {
    const res = await fetch(path, init);
    const wait = Number(res.headers.get('Retry-After') ?? undefined);
    if (left === 0 || res.status !== 503 || !(wait > 0 && wait <= LONGEST_WAIT_S)) return res;
    void res.body?.cancel();
    // Not all of them in the same moment again.
    await pause(wait * 1000 * (1 + Math.random()), init.signal);
  }
}
