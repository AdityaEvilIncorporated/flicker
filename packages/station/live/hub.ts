import { randomUUID } from 'node:crypto';
import { AppError } from '../src/errors';
import type { LiveNotice } from './notices';

export interface LiveHubOptions {
  /** How often each connection gets a sign of life and its sign-in is checked again. */
  readonly beatMs?: number;
  /** How many notices are kept for each restaurant, for screens that were away for a moment. */
  readonly keep?: number;
  readonly maxPerSignIn?: number;
  readonly maxPerTenant?: number;
}

export interface LiveScreen {
  /** From the signed-in session, never from the request. */
  readonly tenantId: string;
  /** Who is signed in, to limit how many connections one sign-in holds. */
  readonly signIn: string;
  /** The id of the last notice this screen got, if it was connected before. */
  readonly after: string | undefined;
  /** Whether the same person is still signed in. */
  readonly stillAllowed: () => Promise<boolean>;
  /** Name and value of each cookie, only to recognise the same browser. */
  readonly cookies: ReadonlySet<string>;
}

export interface LiveHub {
  /** Opens one long answer for one screen. */
  open(screen: LiveScreen): ReadableStream<Uint8Array>;
  publish(tenantId: string, notice: LiveNotice): void;
  /** For a change that concerns every restaurant, such as an emergency stop. */
  publishAll(notice: LiveNotice): void;
  /** Checks now whether these screens are still signed in, and disconnects those that are not. */
  recheck(which: { tenantId: string } | { cookies: ReadonlySet<string> }): void;
  /** Disconnects everyone, so that the server can stop. Screens connect again by themselves. */
  stop(): void;
}

/** Cloudflare ends an answer that is silent for 100 seconds. */
const DEFAULT_BEAT_MS = 30_000;
const DEFAULT_KEEP = 200;
const DEFAULT_MAX_PER_SIGN_IN = 10;
const DEFAULT_MAX_PER_TENANT = 200;
/** A screen that lets this much pile up has stopped reading. */
const MAX_WAITING_BYTES = 64 * 1024;

interface Connection {
  readonly screen: LiveScreen;
  send(text: string): void;
  recheck(): void;
  /** `last` still reaches a screen that is reading. */
  end(last?: string): void;
}

interface Channel {
  /**
   * Made up when the first screen connects. After a restart it differs, which shows that this
   * server cannot know what a returning screen has missed (L-089).
   */
  readonly run: string;
  /** Counted for each restaurant alone: a shared count would show how busy the others are. */
  last: number;
  readonly recent: { readonly n: number; readonly text: string }[];
  readonly connections: Set<Connection>;
  emptySince: number;
}

/** No server has given out this id, so a screen that connects again loads everything. */
const SIGN_IN_ENDED = 'id: ended\nevent: ended\ndata: {}\n\n';

const encoder = new TextEncoder();

/**
 * Keeps open screens up to date, in memory, for a server that runs as one process. A screen that
 * comes back gets what it missed. If that is no longer known, it is told to load everything again.
 */
export function createLiveHub(options: LiveHubOptions = {}): LiveHub {
  const beatMs = options.beatMs ?? DEFAULT_BEAT_MS;
  const keep = options.keep ?? DEFAULT_KEEP;
  const maxPerSignIn = options.maxPerSignIn ?? DEFAULT_MAX_PER_SIGN_IN;
  const maxPerTenant = options.maxPerTenant ?? DEFAULT_MAX_PER_TENANT;
  const channels = new Map<string, Channel>();
  let stopped = false;

  /** Forgets restaurants whose screens have all been gone for a while. */
  function tidy(): void {
    for (const [tenantId, channel] of channels) {
      if (channel.connections.size === 0 && performance.now() - channel.emptySince > 10 * beatMs) {
        channels.delete(tenantId);
      }
    }
  }

  function channelOf(tenantId: string): Channel {
    let channel = channels.get(tenantId);
    if (channel === undefined) {
      tidy();
      channel = { run: randomUUID(), last: 0, recent: [], connections: new Set(), emptySince: 0 };
      channels.set(tenantId, channel);
    }
    return channel;
  }

  /** What the screen missed, or undefined if that is not known. */
  function missedSince(channel: Channel, after: string | undefined): string[] | undefined {
    const [run, count, ...rest] = (after ?? '').split('.');
    if (run !== channel.run || count === undefined || !/^\d{1,15}$/.test(count) || rest.length > 0)
      return undefined;
    const n = Number(count);
    const oldestKnown = channel.last - channel.recent.length;
    if (n < oldestKnown || n > channel.last) return undefined;
    return channel.recent.filter((r) => r.n > n).map((r) => r.text);
  }

  function open(screen: LiveScreen): ReadableStream<Uint8Array> {
    if (stopped) throw new AppError('SERVICE_UNAVAILABLE');
    const channel = channelOf(screen.tenantId);
    const { connections } = channel;
    const own = [...connections].filter((c) => c.screen.signIn === screen.signIn);
    if (connections.size >= maxPerTenant || own.length >= maxPerSignIn) {
      throw new AppError('RATE_LIMITED', { retryAfterSeconds: 60 });
    }

    let controller: ReadableStreamDefaultController<Uint8Array>;
    let beat: ReturnType<typeof setInterval> | undefined;
    let checking = false;
    let checkAgain = false;

    const forget = () => {
      clearInterval(beat);
      if (connections.delete(connection) && connections.size === 0) {
        channel.emptySince = performance.now();
      }
    };
    const check = async () => {
      do {
        checkAgain = false;
        // Not being able to ask also ends it: the screen then tries again, slower each time.
        if (!(await screen.stillAllowed().catch(() => false))) connection.end(SIGN_IN_ENDED);
      } while (checkAgain && connections.has(connection));
    };
    const connection: Connection = {
      screen,
      send(text) {
        if (!connections.has(connection)) return;
        if ((controller.desiredSize ?? 0) <= 0) connection.end();
        else controller.enqueue(encoder.encode(text));
      },
      recheck() {
        // A check under way may have read the sign-in just before it changed.
        checkAgain = true;
        if (checking) return;
        checking = true;
        void check().finally(() => {
          checking = false;
        });
      },
      end(last) {
        if (!connections.has(connection)) return;
        forget();
        if ((controller.desiredSize ?? 0) < MAX_WAITING_BYTES) {
          // Something is still waiting to be read. Closing would wait for that, for ever if the
          // screen has stopped reading, and keep the server from stopping. So cut it off.
          controller.error(new Error('The screen stopped reading'));
          return;
        }
        if (last !== undefined) controller.enqueue(encoder.encode(last));
        controller.close();
      },
    };

    const stream = new ReadableStream<Uint8Array>(
      {
        start(c) {
          controller = c;
          connections.add(connection);
          const missed = missedSince(channel, screen.after);
          connection.send(': connected\n\n');
          if (missed === undefined) {
            connection.send(`id: ${channel.run}.${channel.last}\nevent: reload\ndata: {}\n\n`);
          } else {
            for (const text of missed) connection.send(text);
          }
          beat = setInterval(() => {
            connection.send(': \n\n');
            if (connections.has(connection)) connection.recheck();
          }, beatMs);
          beat.unref();
        },
        cancel: forget,
      },
      new ByteLengthQueuingStrategy({ highWaterMark: MAX_WAITING_BYTES }),
    );
    // The sign-in may have ended between the check that let it in and this moment.
    connection.recheck();
    return stream;
  }

  function publishTo(channel: Channel, notice: LiveNotice): void {
    const n = ++channel.last;
    const text = `id: ${channel.run}.${n}\nevent: change\ndata: ${JSON.stringify(notice)}\n\n`;
    channel.recent.push({ n, text });
    if (channel.recent.length > keep) channel.recent.shift();
    for (const connection of [...channel.connections]) connection.send(text);
  }

  return {
    open,
    publish(tenantId, notice) {
      // Without a channel no screen has been connected, so there is nobody to catch up either.
      const channel = channels.get(tenantId);
      if (channel !== undefined) publishTo(channel, notice);
    },
    publishAll(notice) {
      for (const channel of channels.values()) publishTo(channel, notice);
    },
    recheck(which) {
      const inQuestion =
        'tenantId' in which
          ? [...(channels.get(which.tenantId)?.connections ?? [])]
          : [...channels.values()]
              .flatMap((channel) => [...channel.connections])
              .filter((c) => [...which.cookies].some((cookie) => c.screen.cookies.has(cookie)));
      for (const connection of inQuestion) connection.recheck();
    },
    stop() {
      stopped = true;
      for (const channel of channels.values()) {
        for (const connection of [...channel.connections]) connection.end();
      }
      channels.clear();
    },
  };
}
