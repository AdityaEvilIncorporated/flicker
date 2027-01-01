import { fetchPatiently } from './patient';

/** The one way a screen talks to the server. */

export class ServerError extends Error {
  constructor(
    /**
     * A code of the server, `OFFLINE`, or `FAILED` when the answer was not understood. `ANSWERED`
     * while an owner prepares: their request no longer waits, and nothing was saved.
     */
    readonly code: string,
    readonly status: number,
    message: string,
    /** The whole answer, for refusals that say more than why, such as what is still open. */
    readonly body?: unknown,
    /** After too many tries: how long until the next one counts. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ServerError';
  }
}

/**
 * Whether the same question may well be answered a little later: no connection, a busy or failing
 * server, or an answer that broke off on the way, which arrives as a success nobody can read.
 */
export const mayPass = ({ status }: ServerError): boolean =>
  status < 400 || status === 429 || status >= 500;

export interface CallOptions {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Sent as JSON. A `Blob`, such as a photo or a file, is sent as it is, with its own type. */
  readonly body?: unknown;
  /**
   * The record being written. Send the same one when a write is tried again, so that it happens
   * once. Taken from `body.id` when there is one, else made up for this call.
   */
  readonly recordId?: string;
  /** The screen asked by itself. Without this the device never locks. */
  readonly background?: boolean;
  /** Do not tell the app about a refusal. For its own check of who is signed in. */
  readonly quiet?: boolean;
  readonly signal?: AbortSignal;
  /**
   * Goes out also while the server still takes this browser for someone who has left. For the app's
   * own steps that end or start a sign-in, never for a screen.
   */
  readonly signInStep?: boolean;
  /** Give up after this long, as if there were no connection. The server may still do the work. */
  readonly timeoutMs?: number;
}

/**
 * The server did not answer, or something on the way did instead of it. It may still have done the
 * work: send the same record id again, or save the same thing on the device under that id.
 */
export const isNoAnswer = (error: unknown): boolean =>
  error instanceof ServerError && (error.status < 400 || error.status >= 500);

let isSomeoneElse = () => false;

/**
 * The app says here when the server still takes this browser for someone who has left. Until it has
 * heard, every call ends as if there were no connection: it would be made in that person's name.
 */
export function holdCallsWhile(check: () => boolean): void {
  isSomeoneElse = check;
}

let isPreparing = () => false;

/**
 * The app says here while an owner sets up a restaurant whose request still waits. Every call then
 * says so, and the server opens the setup routes, and nothing else, for that restaurant.
 */
export function prepareWhile(check: () => boolean): void {
  isPreparing = check;
}

let shownRestaurant: string | undefined;

/**
 * The app says here which restaurant its screens show. Every save then names it, so that it is
 * refused, and not saved in the wrong place, once another window has opened a different one.
 */
export function saveOnlyIn(restaurantId: string | undefined): void {
  shownRestaurant = restaurantId;
}

let chosenOutlet: string | undefined;

/**
 * The app says here which outlet an owner chose to look at, on a browser that is no shared device.
 * Everything a screen asks or saves is then about that outlet. None: the first one, or all of them
 * where a screen shows them together.
 */
export function workAt(outletId: string | undefined): void {
  chosenOutlet = outletId;
}
const outletHeader = (): Record<string, string> =>
  chosenOutlet === undefined ? {} : { 'X-Outlet': chosenOutlet };

/** For the few saves that do not go through `callServer`. */
export const restaurantHeader = (): Record<string, string> => ({
  ...(shownRestaurant === undefined ? {} : { 'X-Restaurant': shownRestaurant }),
  ...outletHeader(),
});

/** The address of a picture or file of the restaurant, for an `<img>` or a link. */
export const fileAddress = (path: string): string => {
  if (!isPreparing()) return path;
  return `${path}${path.includes('?') ? '&' : '?'}preparing=1`;
};

export const callsAreHeld = () => isSomeoneElse();

/** Nobody is signed in any more, a dock turned out to be off, or the request no longer waits. */
export type ServerNews = 'signed_out' | 'switches' | 'answered';

const listeners = new Set<(news: ServerNews) => void>();

export function onServerNews(listener: (news: ServerNews) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const tell = (news: ServerNews) => listeners.forEach((listener) => listener(news));

/** Not `PIN_INCORRECT` and the like, which are answers to what someone just typed. */
const SIGNED_OUT = new Set(['UNAUTHORIZED', 'PIN_REQUIRED', 'DEVICE_REQUIRED', 'DEVICE_REMOVED']);

export async function callServer<T>(path: string, options: CallOptions = {}): Promise<T> {
  // What a locked screen reads is read in nobody's name.
  const forLocked = path.startsWith('/api/locked/');
  if (options.signInStep !== true && !forLocked && callsAreHeld()) {
    throw new ServerError('OFFLINE', 0, 'No connection');
  }
  const { method = 'GET', body, background, quiet, signal, timeoutMs } = options;
  const limits = [signal, timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)];
  const stops = limits.filter((s) => s !== undefined);
  const headers: Record<string, string> = {};
  if (background) headers['X-Background'] = '1';
  if (isPreparing()) headers['X-Preparing'] = '1';
  // The app's own check of who is signed in is about no outlet.
  if (!quiet) Object.assign(headers, outletHeader());
  if (method !== 'GET') {
    Object.assign(headers, restaurantHeader());
    const inBody = (body as { id?: unknown } | null | undefined)?.id;
    headers['X-Record-Id'] =
      options.recordId ?? (typeof inBody === 'string' ? inBody : crypto.randomUUID());
  }
  const raw = body instanceof Blob ? body : undefined;
  if (body !== undefined) {
    headers['Content-Type'] = raw ? raw.type || 'application/octet-stream' : 'application/json';
  }

  let res: Response;
  try {
    res = await (options.signInStep ? fetch : fetchPatiently)(path, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(body !== undefined ? { body: raw ?? JSON.stringify(body) } : {}),
      ...(stops.length > 0 ? { signal: AbortSignal.any(stops) } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ServerError('OFFLINE', 0, 'No connection');
  }

  const answer: unknown = await res.json().catch(() => undefined);
  if (res.ok && answer !== undefined) return answer as T;

  const error = (answer as { error?: { code?: string; message?: string } } | undefined)?.error;
  const code = error?.code ?? 'FAILED';
  if (!quiet && SIGNED_OUT.has(code)) tell('signed_out');
  const state = res.headers.get('X-Dock-State');
  if (!quiet && res.status === 403 && state !== null && state !== 'on') tell('switches');
  // Said by the server for anything an owner prepares once their request was answered.
  if (headers['X-Preparing'] !== undefined && code === 'CHANGED_MEANWHILE') {
    if (!quiet) tell('answered');
    throw new ServerError('ANSWERED', res.status, 'Your request was answered. Try again.', answer);
  }
  const wait = Number(res.headers.get('Retry-After') ?? undefined);
  throw new ServerError(
    code,
    res.status,
    error?.message ?? 'Something went wrong',
    answer,
    wait > 0 ? wait : undefined,
  );
}
