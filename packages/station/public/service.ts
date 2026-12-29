import { randomUUID } from 'node:crypto';
import { control, data, type Database, type PublicPlace, type TenantSession } from '@flicker/db';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { deriveKey, hashToken, newToken, sameHash } from '../devices/credentials';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { clientAddress, createRateLimiter } from '../src/rate-limit';
import { readJson } from '../src/record-id';
import {
  getVisitCookieValue,
  parseVisitCookieValue,
  readVisitCookie,
  readVisitCookies,
  setVisitCookie,
  type VisitCredential,
} from './cookies';
import type { DinerVisit } from './visits';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const VISIT_HOURS = 12;
/** A scan carries on with a visit only if it lasts through a long meal. Otherwise it opens a new one. */
const REUSE_IF_LEFT_MS = 6 * HOUR;
/** How long a phone may show an opening page again without asking. */
export const PUBLIC_CACHE_SECONDS = 60;

/**
 * Multi-layer diner request limits (see README.md). Of each shared count, one address gets a third
 * at most so a stranger cannot use it all up. Place-start counters key on `codeId` so replacing a
 * leaked code restores that place immediately, while the restaurant daily cap limits rotation.
 */
export interface DinerLimits {
  readonly visit: number;
  /** Opening pages looked at with one code per minute. */
  readonly pagesAtPlace: number;
  /** Requests from the open visits at one place per minute. */
  readonly visitsAtPlace: number;
  /** Visits opened per minute at one active code. */
  readonly startsAtPlace: number;
  /** Visits opened per hour at one active code. */
  readonly startsAtPlacePerHour: number;
  /** Visits opened per day at one active code (enforced in memory and in Postgres). */
  readonly startsAtPlacePerDay: number;
  /** Visits opened per day across all codes in one restaurant (memory and Postgres). */
  readonly startsPerRestaurantPerDay: number;
  /** Visit-start attempts per minute from one address. */
  readonly startsFromAddress: number;
  /** Visit-start attempts per day from one address. */
  readonly startsFromAddressPerDay: number;
}
const LIMITS: DinerLimits = {
  visit: 120,
  pagesAtPlace: 3_000,
  visitsAtPlace: 3_000,
  startsAtPlace: 600,
  startsAtPlacePerHour: 900,
  startsAtPlacePerDay: 1_500,
  startsPerRestaurantPerDay: 6_000,
  startsFromAddress: 300,
  startsFromAddressPerDay: 5_000,
};
const ADDRESS_SHARE = 1 / 3;
/** For everything diners send from one internet address. Counted before any route runs. */
export const DINER_ADDRESS_LIMIT = 3_000;

/** Addresses used by phones without a login. Staff addresses have a count of their own. */
export const isDinerPath = (path: string): boolean => /^\/api\/(public|visits)(\/|$)/.test(path);

export interface DinerServiceOptions {
  readonly databases: { readonly control: Database; readonly data: Database };
  /** The sign-in secret. Visits get their own key from it. */
  readonly secret: string;
  readonly limits?: Partial<DinerLimits>;
  readonly now?: () => number;
}

export interface DinerRoutesOptions {
  /** The docks that have public pages and are on for this restaurant. */
  readonly openDocks: (session: TenantSession) => Promise<readonly string[]>;
}

export interface DinerService {
  /** Finds the place for `:code`, for pages that anyone may read. */
  readonly openPlace: MiddlewareHandler<StationEnv>;
  /** Checks the visit named by `:visitId` against this browser's cookie. */
  readonly openVisit: MiddlewareHandler<StationEnv>;
  /**
   * Captures only the named visit's cookie value and returns a rate-limit-free check for live
   * streams. Returns false when ended/invalid; throws on transient database errors.
   */
  readonly captureVisitCheck: (c: Context<StationEnv>, visitId: string) => () => Promise<boolean>;
  mount(app: Hono<StationEnv>, options: DinerRoutesOptions): void;
}

interface PlaceId {
  readonly placeId: string;
}
export type OpenPlace = PublicPlace & { readonly restaurantName: string };
const places = new WeakMap<Context<StationEnv>, OpenPlace>();
const visits = new WeakMap<Context<StationEnv>, DinerVisit>();

/** The scanned place, once `openPlace` has run. */
export function getPublicPlace(c: Context<StationEnv>): OpenPlace {
  const place = places.get(c);
  if (place === undefined) throw new AppError('NOT_FOUND');
  return place;
}
/** The visit making this request, if it is one. */
export const findVisit = (c: Context<StationEnv>): DinerVisit | undefined => visits.get(c);
export function getVisit(c: Context<StationEnv>): DinerVisit {
  const visit = findVisit(c);
  if (visit === undefined) throw new AppError('VISIT_ENDED');
  return visit;
}

const startBody = z.strictObject({ code: z.string() });

function retryAfterFrom(oldest: Date | string | null | undefined, at: number): number {
  if (oldest === null || oldest === undefined) return 60;
  const oldestMs = oldest instanceof Date ? oldest.getTime() : Date.parse(oldest);
  if (!Number.isFinite(oldestMs)) return 60;
  return Math.max(1, Math.ceil((oldestMs + DAY - at) / 1000));
}

/** Printed codes and the visits they open, for people without a login. */
export function createDinerService(options: DinerServiceOptions): DinerService {
  const { control: controlDb, data: dataDb } = options.databases;
  const key = deriveKey(options.secret, 'diner-visit');
  const now = options.now ?? (() => Date.now());
  const limits = { ...LIMITS, ...options.limits };

  const counting = new WeakMap<Context<StationEnv>, string>();
  /** Counts one request, and refuses it if there were too many. */
  const counter = (name: string, limit: number, windowMs = MINUTE) => {
    const middleware = createRateLimiter({
      keyPrefix: name,
      limit,
      windowMs,
      keyGenerator: (c) => counting.get(c) ?? 'none',
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
    return async (c: Context<StationEnv>, whose: string) => {
      counting.set(c, whose);
      await middleware(c, async () => undefined);
    };
  };
  const countVisit = counter('visit', limits.visit);
  /** Counts for a shared scope. Checked share-first so a rejected address takes nothing from others. */
  const scopedCounter = <T>(
    name: string,
    limit: number,
    scopeKey: (scope: T) => string,
    windowMs = MINUTE,
  ) => {
    const share = counter(
      `${name}-address`,
      Math.max(1, Math.floor(limit * ADDRESS_SHARE)),
      windowMs,
    );
    const total = counter(name, limit, windowMs);
    return {
      checkShare: (c: Context<StationEnv>, scope: T) =>
        share(c, `${scopeKey(scope)}:${clientAddress(c)}`),
      checkTotal: (c: Context<StationEnv>, scope: T) => total(c, scopeKey(scope)),
      run: async (c: Context<StationEnv>, scope: T) => {
        await share(c, `${scopeKey(scope)}:${clientAddress(c)}`);
        await total(c, scopeKey(scope));
      },
    };
  };
  const placeKey = ({ tenantId, placeId }: TenantSession & PlaceId) => `${tenantId}:${placeId}`;
  const codeKey = ({ tenantId, placeId, codeId }: PublicPlace) =>
    `${tenantId}:${placeId}:${codeId}`;
  const tenantKey = ({ tenantId }: TenantSession) => tenantId;

  // Apart, so that people who only look cannot stop those who are seated.
  const countPage = scopedCounter('place-pages', limits.pagesAtPlace, codeKey).run;
  const countVisitAtPlace = scopedCounter('place-visits', limits.visitsAtPlace, placeKey).run;

  const startPlaceMinute = scopedCounter('place-starts', limits.startsAtPlace, codeKey, MINUTE);
  const startPlaceHour = scopedCounter(
    'place-starts-hour',
    limits.startsAtPlacePerHour,
    codeKey,
    HOUR,
  );
  const startPlaceDay = scopedCounter('place-starts-day', limits.startsAtPlacePerDay, codeKey, DAY);
  const startRestaurantDay = scopedCounter(
    'restaurant-starts-day',
    limits.startsPerRestaurantPerDay,
    tenantKey,
    DAY,
  );
  const checkStartLimits = async (c: Context<StationEnv>, place: PublicPlace) => {
    // Check every per-address share first so an exhausted IP never consumes shared totals,
    // then check totals narrowest-to-widest so a capped code cannot burn wider windows or the restaurant cap.
    await startPlaceMinute.checkShare(c, place);
    await startPlaceHour.checkShare(c, place);
    await startPlaceDay.checkShare(c, place);
    await startRestaurantDay.checkShare(c, place);
    await startPlaceMinute.checkTotal(c, place);
    await startPlaceHour.checkTotal(c, place);
    await startPlaceDay.checkTotal(c, place);
    await startRestaurantDay.checkTotal(c, place);
  };
  const countStartFromAddress = counter('visit-start-address', limits.startsFromAddress, MINUTE);
  const countStartFromAddressDay = counter(
    'visit-start-address-day',
    limits.startsFromAddressPerDay,
    DAY,
  );

  /** The restaurant's name, or undefined if it is not open for business here. */
  async function activeName({ tenantId }: TenantSession): Promise<string | undefined> {
    const [found] = await controlDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ name: control.tenants.name, status: control.tenants.status })
        .from(control.tenants)
        .where(eq(control.tenants.id, tenantId)),
    );
    return found?.status === 'active' ? found.name : undefined;
  }

  /** One answer for a code that is unknown, replaced, misspelt or of a closed restaurant. */
  async function findPlace(
    code: string,
    count?: (place: PublicPlace) => Promise<void>,
  ): Promise<OpenPlace> {
    const place = await dataDb.findPublicPlace(code);
    if (place === undefined) throw new AppError('NOT_FOUND');
    await count?.(place);
    const restaurantName = await activeName(place);
    if (restaurantName === undefined) throw new AppError('NOT_FOUND');
    return { ...place, restaurantName };
  }

  const openPlace: MiddlewareHandler<StationEnv> = async (c, next) => {
    // The answer is kept under its address alone, so it must not depend on who asks: the routes
    // behind this never see a cookie.
    const headers = new Headers(c.req.raw.headers);
    headers.delete('cookie');
    c.req.raw = new Request(c.req.raw, { headers });
    places.set(c, await findPlace(c.req.param('code') ?? '', (place) => countPage(c, place)));
    await next();
    if (c.res.status !== 200) return;
    c.res.headers.delete('set-cookie');
    c.res.headers.set('Cache-Control', `public, max-age=${PUBLIC_CACHE_SECONDS}`);
  };

  /** The visit behind this cookie, or undefined once it has ended. */
  async function findVisitOf(credential: VisitCredential): Promise<PlaceId | undefined> {
    const { tenantId, visitId } = credential;
    const v = data.dinerVisits;
    const [found] = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ placeId: v.placeId, tokenHash: v.tokenHash })
        .from(v)
        .where(
          and(
            eq(v.tenantId, tenantId),
            eq(v.id, visitId),
            isNull(v.endedAt),
            gt(v.expiresAt, new Date(now())),
          ),
        ),
    );
    return found !== undefined && sameHash(found.tokenHash, credential.tokenHash)
      ? found
      : undefined;
  }

  const openVisit: MiddlewareHandler<StationEnv> = async (c, next) => {
    const credential = readVisitCookie(c, key, c.req.param('visitId') ?? '', now());
    if (credential === undefined) throw new AppError('VISIT_ENDED');
    const { tenantId, visitId, placeId } = credential;
    await countVisit(c, visitId);
    const found = await findVisitOf(credential);
    if (found === undefined) throw new AppError('VISIT_ENDED');
    // Only now: phones whose visit has ended must not use up what the next guests need.
    await countVisitAtPlace(c, { tenantId, placeId });
    if ((await activeName({ tenantId })) === undefined) throw new AppError('VISIT_ENDED');
    visits.set(c, { tenantId, visitId, placeId: found.placeId });
    await next();
  };

  /** The visit this phone already has here, so that scanning twice does not open two. */
  async function findOpenVisit(c: Context<StationEnv>, place: PublicPlace) {
    const { tenantId, placeId } = place;
    const held = readVisitCookies(c, key, now()).filter(
      (h) =>
        h.tenantId === tenantId && h.placeId === placeId && h.expiresAt - now() >= REUSE_IF_LEFT_MS,
    );
    if (held.length === 0) return undefined;
    const v = data.dinerVisits;
    const rows = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ id: v.id, tokenHash: v.tokenHash })
        .from(v)
        .where(
          and(
            eq(v.tenantId, tenantId),
            inArray(
              v.id,
              held.map((h) => h.visitId),
            ),
            isNull(v.endedAt),
          ),
        ),
    );
    return held.find((h) =>
      rows.some((row) => row.id === h.visitId && sameHash(row.tokenHash, h.tokenHash)),
    );
  }

  const view = (visit: { visitId: string; expiresAt: number }) => ({
    visitId: visit.visitId,
    expiresAt: new Date(visit.expiresAt).toISOString(),
  });

  function mount(app: Hono<StationEnv>, { openDocks }: DinerRoutesOptions): void {
    /** What a phone asks first after a scan. Looking opens no visit. */
    app.get('/api/public/:code', openPlace, async (c) => {
      const place = getPublicPlace(c);
      return c.json({
        restaurant: { name: place.restaurantName },
        docks: await openDocks({ tenantId: place.tenantId }),
      });
    });

    app.post('/api/visits', async (c) => {
      const address = clientAddress(c);
      await countStartFromAddress(c, address);
      await countStartFromAddressDay(c, address);
      const { code } = await readJson(c, startBody);
      const place = await findPlace(code);
      const open = await findOpenVisit(c, place);
      if (open !== undefined) return c.json(view(open));

      const { tenantId, placeId, codeId } = place;
      await checkStartLimits(c, place);
      const at = now();
      const dayAgo = new Date(at - DAY);
      const visit = {
        tenantId,
        placeId,
        visitId: randomUUID(),
        expiresAt: at + VISIT_HOURS * HOUR,
      };
      const token = newToken();
      await dataDb.withTenant({ tenantId }, async (tx) => {
        // Holds the code while the visit is saved, so replacing it also ends this visit.
        const codes = data.publicCodes;
        const live = await tx
          .select({ id: codes.id })
          .from(codes)
          .where(and(eq(codes.tenantId, tenantId), eq(codes.id, codeId), isNull(codes.retiredAt)))
          .for('share');
        if (live.length === 0) throw new AppError('NOT_FOUND');

        // Persistent backstop so a restart cannot reset the daily caps on a leaked code or restaurant.
        const v = data.dinerVisits;
        const [placeCount] = await tx
          .select({
            n: sql<number>`count(*)::int`,
            oldest: sql<Date | string | null>`min(${v.startedAt})`,
          })
          .from(v)
          .where(and(eq(v.tenantId, tenantId), eq(v.codeId, codeId), gt(v.startedAt, dayAgo)));
        if ((placeCount?.n ?? 0) >= limits.startsAtPlacePerDay) {
          throw new AppError('RATE_LIMITED', {
            retryAfterSeconds: retryAfterFrom(placeCount?.oldest, at),
          });
        }
        const [tenantCount] = await tx
          .select({
            n: sql<number>`count(*)::int`,
            oldest: sql<Date | string | null>`min(${v.startedAt})`,
          })
          .from(v)
          .where(and(eq(v.tenantId, tenantId), gt(v.startedAt, dayAgo)));
        if ((tenantCount?.n ?? 0) >= limits.startsPerRestaurantPerDay) {
          throw new AppError('RATE_LIMITED', {
            retryAfterSeconds: retryAfterFrom(tenantCount?.oldest, at),
          });
        }

        await tx.insert(v).values({
          tenantId,
          id: visit.visitId,
          codeId,
          placeId,
          tokenHash: hashToken(token),
          startedAt: new Date(at),
          expiresAt: new Date(visit.expiresAt),
        });
      });
      setVisitCookie(c, key, { ...visit, token }, at);
      return c.json(view(visit), 201);
    });

    /** Whether this visit is still open. */
    app.get('/api/visits/:visitId', openVisit, (c) =>
      c.json({ visitId: getVisit(c).visitId, open: true }),
    );
  }

  const captureVisitCheck = (c: Context<StationEnv>, visitId: string): (() => Promise<boolean>) => {
    // Capture only this visit's cookie value (never the full request/context or other visits).
    const cookieValue = getVisitCookieValue(c, visitId);
    return async () => {
      const credential = parseVisitCookieValue(cookieValue, key, visitId, now());
      if (credential === undefined) return false;
      if ((await findVisitOf(credential)) === undefined) return false;
      return (await activeName(credential)) !== undefined;
    };
  };

  return { openPlace, openVisit, captureVisitCheck, mount };
}
