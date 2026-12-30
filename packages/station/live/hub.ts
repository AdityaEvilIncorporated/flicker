import { randomUUID } from 'node:crypto';
import { AppError } from '../src/errors';
import {
  assertLiveNotice,
  assertRecordNotice,
  parseLiveId,
  type LiveNotice,
  type RecordLiveNotice,
} from './wire';

export interface LiveHubOptions {
  /** How often each connection gets a sign of life and its sign-in is checked again. */
  readonly beatMs?: number;
  /** How many notices are kept for each restaurant, for screens that were away for a moment. */
  readonly keep?: number;
  /** How many notices are kept for each diner visit channel. */
  readonly visitKeep?: number;
  /** Over how long `reloadDiners` is spread. */
  readonly reloadSpreadMs?: number;
  readonly maxPerSignIn?: number;
  readonly maxPerTenant?: number;
  readonly maxPerVisit?: number;
  readonly maxDinersPerTenant?: number;
  /** All restaurants together, so that phones never take the memory the staff need. */
  readonly maxDiners?: number;
  /** Phones behind one internet address in one restaurant: its whole Wi-Fi, but never every place. */
  readonly maxPerAddressInTenant?: number;
  /** Phones behind one internet address in all restaurants together. */
  readonly maxPerAddress?: number;
  /**
   * Pages behind a printed code, open without a visit. Counted apart from visits, so that people who
   * only look never take the place of those who are seated.
   */
  readonly maxPublic?: number;
  readonly maxPublicPerTenant?: number;
  readonly maxPublicPerAddressInTenant?: number;
  readonly maxPublicPerAddress?: number;
}

export interface LiveScreen {
  /** From the signed-in session, never from the request. */
  readonly tenantId: string;
  /** Only what concerns this dock, numbered apart, for a kitchen screen that is locked. */
  readonly dockId?: string;
  /** Who is signed in, to limit how many connections one sign-in holds. */
  readonly signIn: string;
  /** The id of the last notice this screen got, if it was connected before. */
  readonly after: string | undefined;
  /** Whether the same person is still signed in. */
  readonly stillAllowed: () => Promise<boolean>;
  /** Name and value of each cookie, only to recognise the same browser. */
  readonly cookies: ReadonlySet<string>;
}

export interface VisitScreen {
  /** From the verified visit cookie, never from the request body or query. */
  readonly tenantId: string;
  /** From the verified visit cookie. */
  readonly visitId: string;
  /** Where it connects from, so that one address cannot take every place. */
  readonly address: string;
  /** The id of the last notice this phone got, if it was connected before. */
  readonly after: string | undefined;
  /** True if open, false if definitively ended. Throw on transient database errors. */
  readonly stillAllowed: () => Promise<boolean>;
  /** Spread initial DB heartbeats across `beatMs` so a burst of scans does not spike load. */
  readonly jitter?: boolean;
}

/** A page behind a printed code. Anyone may read it, so there is no visit. */
export type PublicScreen = Omit<VisitScreen, 'visitId'>;

export interface LiveHub {
  /** Opens one long answer for one staff screen. */
  open(screen: LiveScreen): ReadableStream<Uint8Array>;
  /** Opens one long answer bound strictly to one diner visit. */
  openVisit(screen: VisitScreen): ReadableStream<Uint8Array>;
  /** Opens one long answer for a public page of one restaurant. */
  openPublic(screen: PublicScreen): ReadableStream<Uint8Array>;
  publish(tenantId: string, notice: LiveNotice): void;
  /** Publishes an ids-only record notice to one diner visit channel only. */
  publishVisit(tenantId: string, visitId: string, notice: RecordLiveNotice): void;
  /** Publishes an ids-only record notice to every open public page of one restaurant. */
  publishPublic(tenantId: string, notice: RecordLiveNotice): void;
  /**
   * Has every open phone and public page of one restaurant, or of all, load again what it shows. For
   * a switch: they do not hear of those. Spread over a few seconds, because each asks the server.
   */
  reloadDiners(tenantId?: string): void;
  /** For a change that concerns every staff screen, such as an emergency stop. */
  publishAll(notice: LiveNotice): void;
  /** Checks now whether these staff screens are still signed in, and disconnects those that are not. */
  recheck(which: { tenantId: string } | { cookies: ReadonlySet<string> }): void;
  /** Checks now whether diner visit connections are still open, ending closed ones immediately. */
  recheckVisits(tenantId: string, visitIds?: readonly string[]): void;
  /** Returns active connection counts for monitoring and tests. */
  counts(): { readonly staff: number; readonly diners: number; readonly visitChannels: number };
  /** Disconnects everyone, so that the server can stop. Screens connect again by themselves. */
  stop(): void;
}

/** Cloudflare ends an answer that is silent for 100 seconds. */
const DEFAULT_BEAT_MS = 30_000;
const DEFAULT_KEEP = 200;
const DEFAULT_VISIT_KEEP = 50;
const DEFAULT_RELOAD_SPREAD_MS = 10_000;
const DEFAULT_MAX_PER_SIGN_IN = 10;
const DEFAULT_MAX_PER_TENANT = 200;
const DEFAULT_MAX_PER_VISIT = 5;
const DEFAULT_MAX_DINERS_PER_TENANT = 500;
const DEFAULT_MAX_DINERS = 2_000;
const DEFAULT_MAX_PER_ADDRESS_IN_TENANT = 250;
const DEFAULT_MAX_PER_ADDRESS = 500;
const DEFAULT_MAX_PUBLIC = 1_000;
const DEFAULT_MAX_PUBLIC_PER_TENANT = 300;
const DEFAULT_MAX_PUBLIC_PER_ADDRESS_IN_TENANT = 150;
const DEFAULT_MAX_PUBLIC_PER_ADDRESS = 300;
/** A screen that lets this much pile up has stopped reading. */
const MAX_WAITING_BYTES = 64 * 1024;

interface Connection {
  readonly signIn: string;
  readonly cookies: ReadonlySet<string>;
  send(text: string): void;
  recheck(): void;
  /** `last` still reaches a screen that is reading. */
  end(last?: string, removeEmpty?: boolean): void;
}

interface Channel {
  /** Undefined for diners' phones, whose channels are kept apart. */
  readonly tenantId?: string;
  /** Hears only of this dock and of switches. */
  readonly dockId?: string | undefined;
  /**
   * Made up when the first screen connects. After a restart it differs, which shows that this
   * server cannot know what a returning screen has missed (L-089).
   */
  readonly run: string;
  /** Counted per channel alone: a shared count would show how busy others are. */
  last: number;
  readonly recent: { readonly n: number; readonly text: string }[];
  readonly connections: Set<Connection>;
  emptySince: number;
}

/** No server has given out this id, so a screen that connects again loads everything. */
const SIGN_IN_ENDED = 'id: ended\nevent: ended\ndata: {}\n\n';
const VISIT_ENDED = 'id: ended\nevent: visit_ended\ndata: {}\n\n';

const encoder = new TextEncoder();

/**
 * Keeps open screens and diner phones up to date, in memory, for a server that runs as one process.
 * Staff channels are keyed by `tenantId`; diner channels are keyed strictly by `(tenantId, visitId)`
 * so a diner phone never hears another table, another visit, or another restaurant.
 */
export function createLiveHub(options: LiveHubOptions = {}): LiveHub {
  const beatMs = options.beatMs ?? DEFAULT_BEAT_MS;
  const keep = options.keep ?? DEFAULT_KEEP;
  const visitKeep = options.visitKeep ?? DEFAULT_VISIT_KEEP;
  const reloadSpreadMs = options.reloadSpreadMs ?? DEFAULT_RELOAD_SPREAD_MS;
  const maxPerSignIn = options.maxPerSignIn ?? DEFAULT_MAX_PER_SIGN_IN;
  const maxPerTenant = options.maxPerTenant ?? DEFAULT_MAX_PER_TENANT;
  const maxPerVisit = options.maxPerVisit ?? DEFAULT_MAX_PER_VISIT;
  const maxDinersPerTenant = options.maxDinersPerTenant ?? DEFAULT_MAX_DINERS_PER_TENANT;
  const maxDiners = options.maxDiners ?? DEFAULT_MAX_DINERS;
  const maxPerAddressInTenant = options.maxPerAddressInTenant ?? DEFAULT_MAX_PER_ADDRESS_IN_TENANT;
  const maxPerAddress = options.maxPerAddress ?? DEFAULT_MAX_PER_ADDRESS;

  const maxPublic = options.maxPublic ?? DEFAULT_MAX_PUBLIC;
  const maxPublicPerTenant = options.maxPublicPerTenant ?? DEFAULT_MAX_PUBLIC_PER_TENANT;
  const maxPublicPerAddressInTenant =
    options.maxPublicPerAddressInTenant ?? DEFAULT_MAX_PUBLIC_PER_ADDRESS_IN_TENANT;
  const maxPublicPerAddress = options.maxPublicPerAddress ?? DEFAULT_MAX_PUBLIC_PER_ADDRESS;

  const channels = new Map<string, Channel>();
  const visitChannels = new Map<string, Channel>();
  const visitTenants = new Map<string, string>();
  /** Open diner connections: of everyone, of a restaurant, of an address, and of an address in one. */
  const dinerCounts = new Map<string, number>();
  let lastVisitTidy = 0;
  let stopped = false;

  const visitKey = (tenantId: string, visitId: string): string =>
    `${tenantId}:${parseLiveId(visitId)}`;
  /** Not an id, so it is never a visit's. */
  const publicKey = (tenantId: string): string => `${tenantId}:public`;

  /** Forgets restaurants whose staff screens have all been gone for a while. */
  function tidyStaff(): void {
    const now = performance.now();
    for (const [key, channel] of channels) {
      if (channel.connections.size === 0 && now - channel.emptySince > 10 * beatMs) {
        channels.delete(key);
      }
    }
  }

  /** Forgets diner visits whose phones have all been gone for a while. */
  function tidyVisits(force = false): void {
    const now = performance.now();
    if (!force && now - lastVisitTidy < beatMs) return;
    lastVisitTidy = now;
    for (const [key, channel] of visitChannels) {
      if (channel.connections.size === 0 && now - channel.emptySince > 10 * beatMs) {
        visitChannels.delete(key);
        visitTenants.delete(key);
      }
    }
  }

  function newChannel(of: Pick<Channel, 'tenantId' | 'dockId'> = {}): Channel {
    return { ...of, run: randomUUID(), last: 0, recent: [], connections: new Set(), emptySince: 0 };
  }

  function channelOf(tenantId: string, dockId?: string): Channel {
    const key = dockId === undefined ? tenantId : `${tenantId} ${dockId}`;
    let channel = channels.get(key);
    if (channel === undefined) {
      tidyStaff();
      channel = newChannel({ tenantId, dockId });
      channels.set(key, channel);
    }
    return channel;
  }

  const channelsOf = (tenantId: string) =>
    [...channels.values()].filter((channel) => channel.tenantId === tenantId);

  function dinerChannelOf(tenantId: string, key: string): Channel {
    let channel = visitChannels.get(key);
    if (channel === undefined) {
      tidyVisits();
      channel = newChannel();
      visitChannels.set(key, channel);
      visitTenants.set(key, tenantId);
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

  function openStream(
    channel: Channel,
    spec: {
      signIn: string;
      cookies: ReadonlySet<string>;
      after: string | undefined;
      stillAllowed: () => Promise<boolean>;
      endText: string;
      jitter: boolean;
      onOpen?: () => void;
      onClose?: (removeEmpty: boolean) => void;
    },
  ): ReadableStream<Uint8Array> {
    const { connections } = channel;
    let controller: ReadableStreamDefaultController<Uint8Array>;
    let firstBeat: ReturnType<typeof setTimeout> | undefined;
    let beat: ReturnType<typeof setInterval> | undefined;
    let checking = false;
    let checkAgain = false;

    const forget = (removeEmpty = false) => {
      clearTimeout(firstBeat);
      clearInterval(beat);
      firstBeat = undefined;
      beat = undefined;
      if (connections.delete(connection)) {
        if (connections.size === 0) channel.emptySince = performance.now();
        spec.onClose?.(removeEmpty);
      }
    };
    const check = async () => {
      do {
        checkAgain = false;
        let outcome: 'allowed' | 'ended' | 'error';
        try {
          outcome = (await spec.stillAllowed()) ? 'allowed' : 'ended';
        } catch {
          outcome = 'error';
        }
        if (outcome === 'ended') {
          connection.end(spec.endText, spec.endText === VISIT_ENDED);
        } else if (outcome === 'error') {
          // Transient error: close without permanent end event so the client backs off and retries.
          connection.end();
        }
      } while (checkAgain && connections.has(connection));
    };
    const connection: Connection = {
      signIn: spec.signIn,
      cookies: spec.cookies,
      send(text) {
        if (!connections.has(connection)) return;
        if ((controller.desiredSize ?? 0) <= 0) connection.end();
        else controller.enqueue(encoder.encode(text));
      },
      recheck() {
        // A check under way may have read the sign-in or visit just before it changed.
        checkAgain = true;
        if (checking) return;
        checking = true;
        void check().finally(() => {
          checking = false;
        });
      },
      end(last, removeEmpty = false) {
        if (!connections.has(connection)) return;
        forget(removeEmpty);
        if ((controller.desiredSize ?? 0) <= (last === undefined ? MAX_WAITING_BYTES - 1 : 0)) {
          // Something is still waiting to be read (or the buffer is full). Closing would wait for
          // that, for ever if the screen has stopped reading, and keep the server from stopping.
          controller.error(new Error('The screen stopped reading'));
          return;
        }
        if (last !== undefined) controller.enqueue(encoder.encode(last));
        controller.close();
      },
    };

    const tick = () => {
      connection.send(': \n\n');
      if (connections.has(connection)) connection.recheck();
    };

    const stream = new ReadableStream<Uint8Array>(
      {
        start(c) {
          controller = c;
          connections.add(connection);
          spec.onOpen?.();
          const missed = missedSince(channel, spec.after);
          connection.send(': connected\n\n');
          if (missed === undefined) {
            connection.send(`id: ${channel.run}.${channel.last}\nevent: reload\ndata: {}\n\n`);
          } else {
            for (const text of missed) connection.send(text);
          }
          if (spec.jitter) {
            const delay = Math.floor(Math.random() * beatMs);
            firstBeat = setTimeout(() => {
              tick();
              if (!connections.has(connection)) return;
              beat = setInterval(tick, beatMs);
              beat.unref();
            }, delay);
            firstBeat.unref();
          } else {
            beat = setInterval(tick, beatMs);
            beat.unref();
          }
        },
        cancel: () => forget(false),
      },
      new ByteLengthQueuingStrategy({ highWaterMark: MAX_WAITING_BYTES }),
    );
    // The sign-in or visit may have ended between the check that let it in and this moment.
    connection.recheck();
    return stream;
  }

  function open(screen: LiveScreen): ReadableStream<Uint8Array> {
    if (stopped) throw new AppError('SERVICE_UNAVAILABLE');
    const channel = channelOf(screen.tenantId, screen.dockId);
    const { connections } = channel;
    const own = [...connections].filter((c) => c.signIn === screen.signIn);
    if (connections.size >= maxPerTenant || own.length >= maxPerSignIn) {
      throw new AppError('RATE_LIMITED', { retryAfterSeconds: 60 });
    }
    return openStream(channel, {
      signIn: screen.signIn,
      cookies: screen.cookies,
      after: screen.after,
      stillAllowed: screen.stillAllowed,
      endText: SIGN_IN_ENDED,
      jitter: false,
    });
  }

  function openVisit(screen: VisitScreen): ReadableStream<Uint8Array> {
    const { tenantId, address } = screen;
    return openDiner(screen, visitKey(tenantId, screen.visitId), maxPerVisit, [
      ['all', maxDiners],
      [`tenant ${tenantId}`, maxDinersPerTenant],
      [`address ${address}`, maxPerAddress],
      [`tenant ${tenantId} address ${address}`, maxPerAddressInTenant],
    ]);
  }

  function openPublic(screen: PublicScreen): ReadableStream<Uint8Array> {
    const { tenantId, address } = screen;
    return openDiner(screen, publicKey(tenantId), maxPublicPerTenant, [
      ['public', maxPublic],
      [`public address ${address}`, maxPublicPerAddress],
      [`public tenant ${tenantId} address ${address}`, maxPublicPerAddressInTenant],
    ]);
  }

  function openDiner(
    screen: PublicScreen,
    key: string,
    maxInChannel: number,
    counted: readonly (readonly [string, number])[],
  ): ReadableStream<Uint8Array> {
    if (stopped) throw new AppError('SERVICE_UNAVAILABLE');
    if (counted.some(([name, limit]) => (dinerCounts.get(name) ?? 0) >= limit)) {
      throw new AppError('RATE_LIMITED', { retryAfterSeconds: 60 });
    }
    const channel = dinerChannelOf(screen.tenantId, key);
    if (channel.connections.size >= maxInChannel) {
      throw new AppError('RATE_LIMITED', { retryAfterSeconds: 60 });
    }
    return openStream(channel, {
      signIn: `visit:${key}`,
      cookies: new Set(),
      after: screen.after,
      stillAllowed: screen.stillAllowed,
      endText: VISIT_ENDED,
      jitter: screen.jitter ?? false,
      onOpen: () => {
        for (const [name] of counted) dinerCounts.set(name, (dinerCounts.get(name) ?? 0) + 1);
      },
      onClose: (removeEmpty) => {
        for (const [name] of counted) {
          const next = (dinerCounts.get(name) ?? 1) - 1;
          if (next <= 0) dinerCounts.delete(name);
          else dinerCounts.set(name, next);
        }
        if (removeEmpty && channel.connections.size === 0) {
          visitChannels.delete(key);
          visitTenants.delete(key);
        }
      },
    });
  }

  /** Numbers it and keeps it for screens that are away for a moment. */
  function keepIn(channel: Channel, event: 'change' | 'reload', what: object, limit: number) {
    const n = ++channel.last;
    const text = `id: ${channel.run}.${n}\nevent: ${event}\ndata: ${JSON.stringify(what)}\n\n`;
    channel.recent.push({ n, text });
    if (channel.recent.length > limit) channel.recent.shift();
    return text;
  }

  function publishTo(channel: Channel, notice: LiveNotice, limit: number): void {
    const { dockId } = channel;
    if (dockId !== undefined && notice.kind !== 'switches' && notice.dockId !== dockId) return;
    const text = keepIn(channel, 'change', notice, limit);
    for (const connection of [...channel.connections]) connection.send(text);
  }

  return {
    open,
    openVisit,
    openPublic,
    publish(tenantId, notice) {
      const checked = assertLiveNotice(notice);
      // Without a channel no screen has been connected, so there is nobody to catch up either.
      for (const channel of channelsOf(tenantId)) publishTo(channel, checked, keep);
    },
    publishVisit(tenantId, visitId, notice) {
      const checked = assertRecordNotice(notice);
      const channel = visitChannels.get(visitKey(tenantId, visitId));
      if (channel !== undefined) publishTo(channel, checked, visitKeep);
    },
    publishPublic(tenantId, notice) {
      const checked = assertRecordNotice(notice);
      const channel = visitChannels.get(publicKey(tenantId));
      if (channel !== undefined) publishTo(channel, checked, visitKeep);
    },
    reloadDiners(tenantId) {
      for (const [key, owner] of visitTenants) {
        if (tenantId !== undefined && owner !== tenantId) continue;
        const channel = visitChannels.get(key);
        if (channel === undefined) continue;
        const text = keepIn(channel, 'reload', {}, visitKeep);
        for (const connection of channel.connections) {
          setTimeout(() => connection.send(text), Math.random() * reloadSpreadMs).unref();
        }
      }
    },
    publishAll(notice) {
      const checked = assertLiveNotice(notice);
      for (const channel of channels.values()) publishTo(channel, checked, keep);
    },
    recheck(which) {
      const inQuestion =
        'tenantId' in which
          ? channelsOf(which.tenantId).flatMap((channel) => [...channel.connections])
          : [...channels.values()]
              .flatMap((channel) => [...channel.connections])
              .filter((c) => [...which.cookies].some((cookie) => c.cookies.has(cookie)));
      for (const connection of inQuestion) connection.recheck();
    },
    recheckVisits(tenantId, visitIds) {
      const targets: Connection[] = [];
      if (visitIds !== undefined) {
        for (const visitId of visitIds) {
          const channel = visitChannels.get(visitKey(tenantId, visitId));
          if (channel !== undefined) targets.push(...channel.connections);
        }
      } else {
        for (const [key, owner] of visitTenants) {
          if (owner !== tenantId) continue;
          const channel = visitChannels.get(key);
          if (channel !== undefined) targets.push(...channel.connections);
        }
      }
      for (const connection of targets) connection.recheck();
    },
    counts() {
      let staff = 0;
      for (const channel of channels.values()) staff += channel.connections.size;
      const diners = (dinerCounts.get('all') ?? 0) + (dinerCounts.get('public') ?? 0);
      return { staff, diners, visitChannels: visitChannels.size };
    },
    stop() {
      stopped = true;
      for (const channel of channels.values()) {
        for (const connection of [...channel.connections]) connection.end();
      }
      for (const channel of visitChannels.values()) {
        for (const connection of [...channel.connections]) connection.end();
      }
      channels.clear();
      visitChannels.clear();
      visitTenants.clear();
      dinerCounts.clear();
    },
  };
}
