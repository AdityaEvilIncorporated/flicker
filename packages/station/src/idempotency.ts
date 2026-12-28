import type { Context } from 'hono';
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

export interface MemoryIdempotencyStoreOptions {
  readonly maxEntries?: number;
  readonly maxTotalBytes?: number;
  readonly maxEntryBytes?: number;
}

interface StoredEntry {
  readonly result: IdempotentResult;
  readonly bytes: number;
}

const DEFAULT_MAX_ENTRIES = 10_000;
const DEFAULT_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 64 * 1024;
const UTF8_ENCODER = new TextEncoder();

function measureBodyBytes(body: unknown): number | undefined {
  try {
    const encoded = JSON.stringify(body);
    if (encoded === undefined) return 0;
    return UTF8_ENCODER.encode(encoded).byteLength;
  } catch {
    return undefined;
  }
}

/**
 * Bounded in-memory cache for request-level idempotent replays.
 * Optimization and in-process coalescer only — never the sole durability guarantee.
 * Use insertIdempotent against Postgres PRIMARY KEY (tenant_id, id) for permanent guarantees.
 */
export function createMemoryIdempotencyStore(
  options: MemoryIdempotencyStoreOptions = {},
): IdempotencyStore {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new Error('maxEntries must be a positive integer');
  }
  if (!Number.isInteger(maxTotalBytes) || maxTotalBytes < 1) {
    throw new Error('maxTotalBytes must be a positive integer');
  }
  if (!Number.isInteger(maxEntryBytes) || maxEntryBytes < 1) {
    throw new Error('maxEntryBytes must be a positive integer');
  }

  const cache = new Map<string, StoredEntry>();
  let totalBytes = 0;

  const remove = (key: string) => {
    const existing = cache.get(key);
    if (existing !== undefined) {
      totalBytes -= existing.bytes;
      cache.delete(key);
    }
  };

  return {
    get(key) {
      const entry = cache.get(key);
      if (entry !== undefined) {
        // Refresh insertion order for simple LRU eviction.
        cache.delete(key);
        cache.set(key, entry);
        return entry.result;
      }
      return undefined;
    },
    set(key, result) {
      const bytes = measureBodyBytes(result.body);
      if (bytes === undefined || bytes > maxEntryBytes || bytes > maxTotalBytes) {
        return;
      }
      remove(key);
      while (cache.size >= maxEntries || totalBytes + bytes > maxTotalBytes) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        remove(oldest);
      }
      cache.set(key, { result, bytes });
      totalBytes += bytes;
    },
  };
}

export interface RunIdempotentOptions {
  /** Isolation scope (tenant id from session, or explicit non-tenant namespace). */
  readonly scope: string;
  readonly store: IdempotencyStore;
  readonly run: () => Promise<IdempotentResult>;
}

const inFlightByStore = new WeakMap<IdempotencyStore, Map<string, Promise<IdempotentResult>>>();

function getInFlightMap(store: IdempotencyStore): Map<string, Promise<IdempotentResult>> {
  let map = inFlightByStore.get(store);
  if (map === undefined) {
    map = new Map();
    inFlightByStore.set(store, map);
  }
  return map;
}

function isSuccess(status: ContentfulStatusCode): boolean {
  return status >= 200 && status < 300;
}

function replayStatus(status: ContentfulStatusCode): ContentfulStatusCode {
  return status === 201 ? 200 : status;
}

function respond(c: Context<StationEnv>, result: IdempotentResult, isReplay: boolean): Response {
  const markReplay = isReplay && isSuccess(result.status);
  if (markReplay) {
    c.header('X-Idempotent-Replay', 'true');
  }
  return c.json(result.body, markReplay ? replayStatus(result.status) : result.status);
}

/**
 * Deduplicates identical state-changing requests in-process by (scope, method, path, X-Record-Id).
 * In-process optimization only: permanent cross-restart durability requires insertIdempotent in Postgres.
 */
export async function runIdempotent(
  c: Context<StationEnv>,
  options: RunIdempotentOptions,
): Promise<Response> {
  if (options.scope.trim().length === 0 || options.scope.includes('\0')) {
    throw new AppError('INTERNAL_ERROR');
  }
  const id = c.get('recordId');
  if (id === undefined) {
    throw new AppError('RECORD_ID_REQUIRED');
  }
  const normalizedId = id.toLowerCase();
  const method = c.req.method.toUpperCase();
  const path = c.req.path;
  // Length-prefixed encoding prevents collisions across delimiters, middleware patterns, and dynamic paths.
  const key = `${options.scope.length}:${options.scope}|${method}|${path.length}:${path}|${normalizedId}`;

  const cached = options.store.get(key);
  if (cached !== undefined) {
    return respond(c, cached, true);
  }

  const inFlight = getInFlightMap(options.store);
  const existingPromise = inFlight.get(key);
  if (existingPromise !== undefined) {
    const result = await existingPromise;
    return respond(c, result, true);
  }

  const promise = options.run();
  inFlight.set(key, promise);
  try {
    const result = await promise;
    if (isSuccess(result.status)) {
      options.store.set(key, result);
    }
    return respond(c, result, false);
  } finally {
    inFlight.delete(key);
  }
}
