import { parseLiveNotice, type LiveNotice } from './wire';

export type { LiveNotice } from './wire';

// Runs in the browser. Keep it free of server code and heavy dependencies.

/** Send with every request a screen makes by itself, or the device never locks. */
export const BACKGROUND_HEADERS = { 'X-Background': '1' } as const;

export interface LiveOptions {
  /**
   * Load everything the screen shows. Called when the connection first opens, and when it comes
   * back after a gap that the server cannot fill, such as its own restart.
   */
  readonly onReload: () => void;
  /** What changed, a moment's worth at a time and without repeats. */
  readonly onChange: (notices: readonly LiveNotice[]) => void;
  /** Nobody is signed in here any more (or the diner visit ended). Open a new one after sign-in/scan. */
  readonly onSignedOut: () => void;
  readonly url?: string;
  /** For tests. */
  readonly fetch?: typeof fetch;
  readonly firstRetryMs?: number;
  readonly silenceMs?: number;
}

export interface LiveConnection {
  /** Connects afresh and loads again, at once. For when the browser says it is online again. */
  retryNow(): void;
  /**
   * For when the page is looked at again. A phone that slept may hold a line that died meanwhile
   * without a word. A line that is alive stays, because each connection counts.
   */
  wake(): void;
  close(): void;
}

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 60_000;
/** The server gives a sign of life every 30 seconds. */
const SILENCE_MS = 75_000;
/** A connection that lasted this long worked, so the next try may be soon again. */
const LASTED_MS = 60_000;
const COLLECT_MS = 100;

function parseEventId(id: string | undefined): { run: string; count: number } | undefined {
  if (id === undefined) return undefined;
  const parts = id.split('.');
  const [run, count] = parts;
  if (parts.length !== 2 || run === undefined || count === undefined || !/^\d{1,15}$/.test(count)) {
    return undefined;
  }
  return { run, count: Number(count) };
}

/**
 * Opens the one connection of a page: share it between everything on the page. It connects again by
 * itself, slower each time, because each try counts towards the free daily limit.
 */
export function connectLive(options: LiveOptions): LiveConnection {
  const { onReload, onChange, onSignedOut, url = '/api/live' } = options;
  const request = options.fetch ?? ((input, init) => fetch(input, init));
  const firstRetryMs = options.firstRetryMs ?? FIRST_RETRY_MS;
  const silenceMs = options.silenceMs ?? SILENCE_MS;

  let closed = false;
  let lastId: string | undefined;
  let failures = 0;
  let heardAt = 0;
  let atOnce = false;
  let current: AbortController | undefined;
  /** Set only while waiting between two tries. */
  let endWait: (() => void) | undefined;
  let collected = new Map<string, LiveNotice>();
  let handOver: ReturnType<typeof setTimeout> | undefined;

  function dropCollected(): void {
    clearTimeout(handOver);
    handOver = undefined;
    collected = new Map();
  }

  function scheduleReload(): void {
    // Loading everything covers any collected notices too.
    dropCollected();
    // Later, so that a fault in the page does not look like a lost connection.
    setTimeout(() => {
      if (!closed) onReload();
    });
  }

  function receive(message: string): void {
    if (closed) return;
    const fields = new Map<string, string>();
    for (const line of message.split('\n')) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const value = line[colon + 1] === ' ' ? line.slice(colon + 2) : line.slice(colon + 1);
      fields.set(line.slice(0, colon), value);
    }
    const id = fields.get('id');
    const event = fields.get('event');
    if (event === 'visit_ended') {
      close();
      onSignedOut();
      return;
    }
    if (event === 'reload') {
      if (id !== undefined) lastId = id;
      scheduleReload();
      return;
    }
    if (event === 'change') {
      const prev = parseEventId(lastId);
      const next = parseEventId(id);
      if (prev !== undefined && next !== undefined) {
        if (next.run !== prev.run || next.count > prev.count + 1) {
          lastId = id;
          scheduleReload();
          return;
        }
        if (next.count <= prev.count) return;
      }
      // Also for a notice this page does not know, or the next one would look like a gap.
      if (id !== undefined) lastId = id;
      let parsed: unknown;
      try {
        parsed = JSON.parse(fields.get('data') ?? '');
      } catch {
        return;
      }
      const notice = parseLiveNotice(parsed);
      if (notice === undefined) return;
      collected.set(JSON.stringify(notice), notice);
      handOver ??= setTimeout(() => {
        if (closed) return;
        const notices = [...collected.values()];
        dropCollected();
        onChange(notices);
      }, COLLECT_MS);
      return;
    }
    if (id !== undefined) lastId = id;
  }

  /** Returns false when nobody is signed in any more. */
  async function connectOnce(): Promise<boolean> {
    const abort = new AbortController();
    current = abort;
    let silence: ReturnType<typeof setTimeout> | undefined;
    const heard = () => {
      heardAt = Date.now();
      clearTimeout(silence);
      silence = setTimeout(() => abort.abort(), silenceMs);
    };
    try {
      heard();
      const res = await request(url, {
        headers: {
          ...BACKGROUND_HEADERS,
          Accept: 'text/event-stream',
          ...(lastId !== undefined ? { 'Last-Event-ID': lastId } : {}),
        },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: abort.signal,
      });
      if (res.status === 401 || res.status === 403) return false;
      if (!res.ok || res.body === null) {
        abort.abort();
        return true;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let unread = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done || closed) return true;
        heard();
        unread += decoder.decode(value, { stream: true });
        const messages = unread.split('\n\n');
        unread = messages.pop() ?? '';
        for (const message of messages) receive(message);
      }
    } catch {
      return true;
    } finally {
      clearTimeout(silence);
    }
  }

  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      endWait = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  async function run(): Promise<void> {
    while (!closed) {
      const startedAt = Date.now();
      const signedIn = await connectOnce();
      if (closed) return;
      if (!signedIn) {
        close();
        onSignedOut();
        return;
      }
      if (atOnce) {
        atOnce = false;
        continue;
      }
      if (Date.now() - startedAt >= LASTED_MS) failures = 0;
      const longest = Math.min(LONGEST_RETRY_MS, firstRetryMs * 2 ** Math.min(failures++, 20));
      // Not all screens at the same moment when the server comes back.
      await wait(longest * (0.5 + Math.random() / 2));
      endWait = undefined;
    }
  }

  function close(): void {
    closed = true;
    dropCollected();
    current?.abort();
    endWait?.();
  }

  function retryNow(): void {
    if (closed) return;
    failures = 0;
    // A notice may have arrived just before the network went, and the load it asked for failed.
    // Without this id the server answers with `reload`, so the page loads everything again.
    lastId = undefined;
    if (endWait !== undefined) {
      endWait();
      return;
    }
    atOnce = true;
    current?.abort();
  }

  void run();
  return {
    retryNow,
    wake() {
      // Alive, it would have said something in this time.
      if (endWait !== undefined || Date.now() - heardAt > silenceMs / 2) retryNow();
    },
    close,
  };
}
