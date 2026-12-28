import type { Context } from 'hono';
import { routePath } from 'hono/route';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { StationEnv } from './app';
import { AppError } from './errors';

export interface InsertIdempotentOptions<TRecord> {
  /** Runs INSERT ... ON CONFLICT DO NOTHING RETURNING ... */
  readonly insert: () => Promise<readonly TRecord[]>;
  /** Loads the existing row by (tenant_id, id) when insert returned nothing. */
  readonly find: () => Promise<TRecord | undefined>;
}

/**
 * Permanent, restart-safe idempotency for database tables keyed by (tenant_id, id).
 * Returning replay=true leaves the original row untouched.
 */
export async function insertIdempotent<TRecord>(
  options: InsertIdempotentOptions<TRecord>,
): Promise<{ record: TRecord; replay: boolean }> {
  const inserted = await options.insert();
  const created = inserted[0];
  if (created !== undefined) {
    return { record: created, replay: false };
  }
  const existing = await options.find();
  if (existing !== undefined) {
    return { record: existing, replay: true };
  }
  throw new AppError('CONFLICT');
}

export interface IdempotentResult {
  readonly status: ContentfulStatusCode;
  readonly body: unknown;
}

export interface IdempotencyStore {
  get(key: string): IdempotentResult | undefined;
  set(key: string, result: IdempotentResult): void;
}

const DEFAULT_MAX_ENTRIES = 10_000;

/** Bounded in-memory cache for request-level idempotent replays. */
export function createMemoryIdempotencyStore(
  options: { readonly maxEntries?: number } = {},
): IdempotencyStore {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new Error('maxEntries must be a positive integer');
  }
  const cache = new Map<string, IdempotentResult>();

  return {
    get(key) {
      const value = cache.get(key);
      if (value !== undefined) {
        // Refresh insertion order for simple LRU eviction.
        cache.delete(key);
        cache.set(key, value);
      }
      return value;
    },
    set(key, result) {
      if (cache.has(key)) {
        cache.delete(key);
      } else if (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, result);
    },
  };
}

export interface RunIdempotentOptions {
  /** Isolation scope (tenant id from session, or explicit non-tenant namespace). */
  readonly scope: string;
  readonly store: IdempotencyStore;
  readonly inFlight?: Map<string, Promise<IdempotentResult>>;
  readonly run: () => Promise<IdempotentResult>;
}

const defaultInFlight = new WeakMap<IdempotencyStore, Map<string, Promise<IdempotentResult>>>();

function getInFlightMap(
  store: IdempotencyStore,
  override?: Map<string, Promise<IdempotentResult>>,
): Map<string, Promise<IdempotentResult>> {
  if (override !== undefined) return override;
  let map = defaultInFlight.get(store);
  if (map === undefined) {
    map = new Map();
    defaultInFlight.set(store, map);
  }
  return map;
}

function replayStatus(status: ContentfulStatusCode): ContentfulStatusCode {
  return status === 201 ? 200 : status;
}

function respond(c: Context<StationEnv>, result: IdempotentResult, isReplay: boolean): Response {
  if (isReplay) {
    c.header('X-Idempotent-Replay', 'true');
  }
  return c.json(result.body, isReplay ? replayStatus(result.status) : result.status);
}

/**
 * Deduplicates identical state-changing requests by (scope, method, route, X-Record-Id).
 * Concurrent duplicate requests share one execution; only 2xx responses are cached.
 */
export async function runIdempotent(
  c: Context<StationEnv>,
  options: RunIdempotentOptions,
): Promise<Response> {
  if (options.scope.length === 0) {
    throw new AppError('INTERNAL_ERROR');
  }
  const id = c.get('recordId');
  if (id === undefined) {
    throw new AppError('RECORD_ID_REQUIRED');
  }
  const routeKey = routePath(c) || c.req.path;
  const key = `${options.scope}\0${c.req.method.toUpperCase()}\0${routeKey}\0${id}`;

  const cached = options.store.get(key);
  if (cached !== undefined) {
    return respond(c, cached, true);
  }

  const inFlight = getInFlightMap(options.store, options.inFlight);
  const existingPromise = inFlight.get(key);
  if (existingPromise !== undefined) {
    const result = await existingPromise;
    return respond(c, result, true);
  }

  const promise = options.run();
  inFlight.set(key, promise);
  try {
    const result = await promise;
    if (result.status >= 200 && result.status < 300) {
      options.store.set(key, result);
    }
    return respond(c, result, false);
  } finally {
    inFlight.delete(key);
  }
}
