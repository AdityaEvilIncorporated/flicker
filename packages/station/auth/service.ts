import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { control, openDatabase, type Database, type Tx } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { makeSignature, symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { and, eq, gt, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import pg from 'pg';
import { z } from 'zod';
import { recordActivity } from '../activity/record';
import { deriveKey, readDeviceCookie, sameHash } from '../devices/credentials';
import type { StationEnv } from '../src/app';
import { AppError, BUSY_SECONDS, classifyError } from '../src/errors';
import { createLogger, type SafeLogger } from '../src/logger';
import { parseAllowedOrigins } from '../src/origin';
import { clientAddress, createRateLimiter, type RateLimitOptions } from '../src/rate-limit';
import { readJson } from '../src/record-id';
import {
  assertHostSetCookieHeader,
  AUTH_COOKIE_NAMES,
  buildClearCookieHeader,
  buildSessionSetCookieHeader,
  copyVerifiedSetCookies,
  HOST_COOKIE_ATTRIBUTES,
} from './cookies';
import { type EmailAdapter, EmailNotSentError } from './email';
import { encodeBase32, matchTotpStep } from './totp';

/**
 * Better Auth refuses with a status below 500. Anything else, such as no free connection to the
 * database, says nothing about the person, so the page tries again.
 */
function notTheirFault(err: unknown): void {
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status === 'number' && status < 500) return;
  throw new AppError('SERVICE_UNAVAILABLE', { cause: err, retryAfterSeconds: BUSY_SECONDS });
}

const MIN_SECRET_LENGTH = 32;
const DEFAULT_ISSUER = 'Flicker';
const DEFAULT_OTP_EXPIRES_IN_SECONDS = 300;
const DEFAULT_OTP_ALLOWED_ATTEMPTS = 3;
const DEFAULT_SESSION_EXPIRES_IN_SECONDS = 7 * 24 * 60 * 60;
const DEFAULT_TWO_FACTOR_MAX_FAILED_ATTEMPTS = 10;
const DEFAULT_TWO_FACTOR_LOCKOUT_SECONDS = 900;
const DEFAULT_MAX_LIMIT_KEYS = 10_000;
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 1;
const TOTP_SECRET_BYTES = 20;
const FRESH_SIGN_IN_MINUTES = 10;
/** How long the browser that turned on two-step may still finish if the answer never arrived. */
const LOST_ANSWER_MINUTES = 10;
const RECOVERY_CODES = 8;
/** 80 bits: 16 letters and digits, shown in groups of four. */
const RECOVERY_CODE_BYTES = 10;

const PASSED_EVENTS = {
  confirm: 'auth.totp_confirm_succeeded',
  verify: 'auth.totp_verify_succeeded',
  recover: 'auth.recovery_code_used',
  renew: 'auth.recovery_codes_renewed',
} as const;
const FAILED_EVENTS = {
  confirm: 'auth.totp_confirm_failed',
  verify: 'auth.totp_verify_failed',
  recover: 'auth.recovery_code_failed',
  renew: 'auth.recovery_codes_renew_failed',
} as const;

const normalizedEmailSchema = z
  .string()
  .trim()
  .normalize('NFC')
  .toLowerCase()
  .max(320)
  .pipe(z.email());

const emailBodySchema = z.strictObject({
  email: normalizedEmailSchema,
});

const verifyOtpBodySchema = z.strictObject({
  email: normalizedEmailSchema,
  otp: z.string().regex(/^\d{6}$/),
});

const totpCodeBodySchema = z.strictObject({
  code: z.string().regex(/^\d{6}$/),
});

const recoveryCodeBodySchema = z.strictObject({
  // Typed from paper, so small letters, spaces and dashes are fine.
  code: z
    .string()
    .max(40)
    .transform((typed) => typed.replace(/[\s-]/g, '').toUpperCase())
    .pipe(z.string().regex(/^[A-Z2-7]{16}$/)),
});

const selectTenantBodySchema = z.strictObject({
  tenantId: recordId,
});

export interface AuthRateLimitConfig {
  readonly otpSendIp?: RateLimitOptions;
  readonly otpSendEmail?: { readonly limit?: number; readonly windowMs?: number };
  readonly signupSendAll?: { readonly limit?: number; readonly windowMs?: number };
  readonly signupSendNetwork?: { readonly limit?: number; readonly windowMs?: number };
  readonly signupSendAddress?: { readonly limit?: number; readonly windowMs?: number };
  readonly otpVerifyIp?: RateLimitOptions;
  readonly otpVerifyEmail?: { readonly limit?: number; readonly windowMs?: number };
  readonly totpSetupIp?: RateLimitOptions;
  readonly totpConfirmIp?: RateLimitOptions;
  readonly totpVerifyIp?: RateLimitOptions;
  readonly recoveryCodesIp?: RateLimitOptions;
  readonly recoverIp?: RateLimitOptions;
  readonly selectTenantIp?: RateLimitOptions;
  readonly signOutIp?: RateLimitOptions;
}

export interface AuthServiceOptions {
  /** Postgres URL for role `flicker_auth` on `flicker_control`. Better Auth gets its own Pool (L-043). */
  readonly authDatabaseUrl: string;
  /** Optional separate Database handle for `flicker_auth` (if omitted, one is opened and closed). */
  readonly authDb?: Database;
  /** `flicker_app` on the restaurant data, for the activity log. Left out, nothing is logged there. */
  readonly dataDb?: Database;
  /** High-entropy signing and encryption key (minimum 32 characters). */
  readonly secret: string;
  /** Canonical origin URL of the app serving `/api/auth/*` (e.g. `https://app.flicker.example.com`). */
  readonly baseUrl: string;
  readonly trustedOrigins: readonly string[];
  readonly allowLoopbackHttp?: boolean;
  readonly emailAdapter: EmailAdapter;
  readonly logger?: SafeLogger;
  readonly issuer?: string;
  readonly otpExpiresInSeconds?: number;
  readonly otpAllowedAttempts?: number;
  readonly sessionExpiresInSeconds?: number;
  readonly twoFactorMaxFailedAttempts?: number;
  readonly twoFactorLockoutSeconds?: number;
  readonly poolMax?: number;
  readonly now?: () => number;
  readonly rateLimits?: AuthRateLimitConfig;
}

export interface AuthTenantSummary {
  readonly id: string;
  readonly name: string;
  readonly status: string;
}

export interface AuthSessionInfo {
  readonly sessionId: string;
  readonly userId: string;
  readonly accountKind: control.AccountKind;
  readonly twoFactorEnabled: boolean;
  readonly twoFactorVerified: boolean;
  readonly activeTenantId: string | null;
  /** When this person signed in, not when the session was last used. */
  readonly createdAt: Date;
  /** True if it was used on a shared device, so it must not give an owner's rights anywhere. */
  readonly sharedDevice: boolean;
}

export interface AuthService {
  /** Exposes Better Auth's API key list strictly for the L-068 manifest test. */
  listBetterAuthApiKeys(): readonly string[];
  /** Waits for queued background mail deliveries (used by tests and shutdown). */
  flushBackgroundTasks(): Promise<void>;
  /** Middleware requiring a valid session whose second factor step is complete. */
  readonly requireAuthSession: MiddlewareHandler<StationEnv>;
  /** The signed-in person, or null if there is none or a second step is still missing. */
  readSession(c: Context<StationEnv>): Promise<AuthSessionInfo | null>;
  /** Ends this browser's email sign-in and clears its cookies. */
  endSession(c: Context<StationEnv>): Promise<void>;
  /** Mounts only the explicit allowlisted `/api/auth/*` routes and blocks all others with 404. */
  mount(app: Hono<StationEnv>): void;
  close(): Promise<void>;
}

/**
 * Whether the email code was entered in the last few minutes. Anything that could lock the owner
 * out needs this, because a sign-in may have been left open for someone else to find.
 */
export function isFreshSignIn(session: Pick<AuthSessionInfo, 'createdAt'>, nowMs: number): boolean {
  return nowMs - session.createdAt.getTime() <= FRESH_SIGN_IN_MINUTES * 60_000;
}

const sessionStore = new WeakMap<Request, AuthSessionInfo>();

/** Reads the verified session placed on the request by `requireAuthSession`. */
export function getAuthSession(c: Context<StationEnv>): AuthSessionInfo | undefined {
  return sessionStore.get(c.req.raw);
}

interface KeyedBucket {
  count: number;
  resetAt: number;
}

function createKeyedLimiter(options: {
  readonly prefix: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly now: () => number;
  readonly maxKeys?: number;
}) {
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_LIMIT_KEYS;
  const buckets = new Map<string, KeyedBucket>();

  const prune = (timestamp: number) => {
    while (buckets.size >= maxKeys) {
      const first = buckets.entries().next();
      if (first.done) break;
      const [k, b] = first.value;
      buckets.delete(k);
      if (b.resetAt > timestamp) break;
    }
    for (const [k, b] of buckets) {
      if (b.resetAt <= timestamp) buckets.delete(k);
      else break;
    }
  };

  return (
    rawIdentifier: string,
  ): { allowed: boolean; retryAfterSeconds: number; justExceeded: boolean } => {
    const timestamp = options.now();
    const digest = createHash('sha256').update(rawIdentifier).digest('hex');
    const key = `${options.prefix}:${digest}`;
    let bucket = buckets.get(key);
    if (bucket === undefined || timestamp >= bucket.resetAt) {
      if (bucket !== undefined) buckets.delete(key);
      else prune(timestamp);
      bucket = { count: 0, resetAt: timestamp + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > options.limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - timestamp) / 1000)),
        justExceeded: bucket.count === options.limit + 1,
      };
    }
    return { allowed: true, retryAfterSeconds: 0, justExceeded: false };
  };
}

function clearAuthCookies(c: Context<StationEnv>): void {
  for (const cookieName of Object.values(AUTH_COOKIE_NAMES)) {
    c.header('Set-Cookie', buildClearCookieHeader(cookieName), { append: true });
  }
}

function normalizeAccountKind(raw: string): control.AccountKind {
  return raw === 'admin' ? 'admin' : 'owner';
}

function isAdminSetupRequired(
  session: Pick<AuthSessionInfo, 'accountKind' | 'twoFactorEnabled'>,
): boolean {
  return session.accountKind === 'admin' && !session.twoFactorEnabled;
}

function isSessionFullyVerified(session: AuthSessionInfo): boolean {
  return session.twoFactorVerified && !isAdminSetupRequired(session);
}

/**
 * Whoever turns on the second step decides who can sign in from then on. A stranger at a forgotten
 * sign-in, or at a till the owner just used, could add their own authenticator and keep the owner
 * out for good. So it takes a new sign-in, on a browser that is not a shared device.
 */
function assertMayTurnOnTwoStep(session: AuthSessionInfo, nowMs: number): void {
  if (session.sharedDevice) throw new AppError('FORBIDDEN');
  if (!isFreshSignIn(session, nowMs)) throw new AppError('UNAUTHORIZED');
}

function buildTotpUri(issuer: string, email: string, encodedKey: string): string {
  const params = new URLSearchParams({
    secret: encodedKey,
    issuer,
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?${params.toString()}`;
}

/**
 * Builds the sign-in service backed by Better Auth (`emailOTP` + `twoFactor`),
 * dedicated `flicker_auth` Postgres pool (L-043), `__Host-` cookies (D-005),
 * mandatory post-OTP second factor enforcement (L-047, L-140), and strict allowlist (L-068).
 */
export function createAuthService(options: AuthServiceOptions): AuthService {
  const secret = options.secret.trim();
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error('Auth secret must be at least 32 characters');
  }

  // The staff service signs device cookies with this key, made from the secret exactly as given.
  const deviceCookieKey = deriveKey(options.secret, 'device-cookie');
  const isSharedDevice = (c: Context<StationEnv>) =>
    readDeviceCookie(c, deviceCookieKey) !== undefined;
  const emailCodeKey = deriveKey(secret, 'email-code');
  const recoveryCodeKey = deriveKey(secret, 'recovery-code');
  const hashRecoveryCode = (userId: string, code: string) =>
    createHmac('sha256', recoveryCodeKey).update(`${userId}.${code}`).digest('base64url');

  /** New codes as the person sees them, and what is kept of them. */
  const makeRecoveryCodes = (userId: string) => {
    const codes = Array.from({ length: RECOVERY_CODES }, () =>
      encodeBase32(randomBytes(RECOVERY_CODE_BYTES)),
    );
    return {
      recoveryCodes: codes.map((code) => code.replace(/(.{4})(?=.)/g, '$1-')),
      recoveryHashes: codes.map((code) => hashRecoveryCode(userId, code)).join(' '),
    };
  };

  const allowLoopbackHttp = options.allowLoopbackHttp ?? false;
  parseAllowedOrigins([options.baseUrl], { allowLoopbackHttp });
  const trustedOrigins = [...parseAllowedOrigins(options.trustedOrigins, { allowLoopbackHttp })];

  const issuer = (options.issuer ?? DEFAULT_ISSUER).trim();
  const otpExpiresInSeconds = options.otpExpiresInSeconds ?? DEFAULT_OTP_EXPIRES_IN_SECONDS;
  const otpAllowedAttempts = options.otpAllowedAttempts ?? DEFAULT_OTP_ALLOWED_ATTEMPTS;
  const sessionExpiresInSeconds =
    options.sessionExpiresInSeconds ?? DEFAULT_SESSION_EXPIRES_IN_SECONDS;
  const twoFactorMaxFailedAttempts =
    options.twoFactorMaxFailedAttempts ?? DEFAULT_TWO_FACTOR_MAX_FAILED_ATTEMPTS;
  const twoFactorLockoutSeconds =
    options.twoFactorLockoutSeconds ?? DEFAULT_TWO_FACTOR_LOCKOUT_SECONDS;
  const wallNow = options.now ?? (() => Date.now());
  const monotonicNow = options.now ?? (() => Math.trunc(performance.now()));
  const poolMax = options.poolMax ?? 5;
  const serviceLogger = options.logger ?? createLogger();

  const pendingBackground = new Set<Promise<unknown>>();
  const trackBackgroundTask = (promise: Promise<unknown>): void => {
    const tracked = promise
      .catch(() => undefined)
      .finally(() => {
        pendingBackground.delete(tracked);
      });
    pendingBackground.add(tracked);
  };

  async function flushBackgroundTasks(): Promise<void> {
    while (pendingBackground.size > 0) {
      await Promise.allSettled([...pendingBackground]);
    }
  }

  // Better Auth gets its own pg.Pool and Drizzle instance (L-043).
  const betterAuthPool = new pg.Pool({
    connectionString: options.authDatabaseUrl,
    max: poolMax,
    connectionTimeoutMillis: 5_000,
  });
  betterAuthPool.on('error', () => undefined);
  betterAuthPool.on('connect', (client) => void client.on('error', () => undefined));

  const ownsAuthDb = options.authDb === undefined;
  let authDb: Database | undefined;
  let auth: ReturnType<typeof createBetterAuthInstance>;
  let signupAuth: ReturnType<typeof createBetterAuthInstance>;

  /**
   * `newPeople`: the right code for an unknown address makes a sign-in for it. Only signup does
   * that. Sign-in itself sends nothing to an address nobody has.
   */
  const createBetterAuthInstance = (baDb: ReturnType<typeof drizzle>, newPeople = false) =>
    betterAuth({
      secret,
      baseURL: options.baseUrl,
      trustedOrigins,
      database: drizzleAdapter(baDb, {
        provider: 'pg',
        usePlural: false,
        schema: {
          user: control.authUsers,
          session: control.authSessions,
          account: control.authAccounts,
          verification: control.authVerifications,
          twoFactor: control.authTwoFactors,
        },
      }),
      user: {
        additionalFields: {
          accountKind: {
            type: 'string',
            required: false,
            defaultValue: 'owner',
            input: false,
          },
        },
      },
      session: {
        expiresIn: sessionExpiresInSeconds,
        additionalFields: {
          twoFactorVerified: {
            type: 'boolean',
            required: false,
            defaultValue: false,
            input: false,
          },
          activeTenantId: {
            type: 'string',
            required: false,
            input: false,
          },
        },
      },
      advanced: {
        database: { generateId: () => randomUUID() },
        // Read visitor IP only from Cloudflare's header, never spoofable x-forwarded-for (L-132).
        ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
        // Send outbound OTP emails asynchronously so latency does not distinguish accounts (L-069).
        backgroundTasks: { handler: trackBackgroundTask },
        // Disable Better Auth's __Secure- prefix so exact __Host- names are preserved without doubling.
        useSecureCookies: false,
        crossSubDomainCookies: { enabled: false },
        defaultCookieAttributes: HOST_COOKIE_ATTRIBUTES,
        cookies: {
          session_token: {
            name: AUTH_COOKIE_NAMES.sessionToken,
            attributes: HOST_COOKIE_ATTRIBUTES,
          },
          session_data: {
            name: AUTH_COOKIE_NAMES.sessionData,
            attributes: HOST_COOKIE_ATTRIBUTES,
          },
          dont_remember: {
            name: AUTH_COOKIE_NAMES.dontRemember,
            attributes: HOST_COOKIE_ATTRIBUTES,
          },
          two_factor: {
            name: AUTH_COOKIE_NAMES.twoFactor,
            attributes: HOST_COOKIE_ATTRIBUTES,
          },
          trust_device: {
            name: AUTH_COOKIE_NAMES.trustDevice,
            attributes: HOST_COOKIE_ATTRIBUTES,
          },
          account_data: {
            name: AUTH_COOKIE_NAMES.accountData,
            attributes: HOST_COOKIE_ATTRIBUTES,
          },
        },
      },
      plugins: [
        emailOTP({
          disableSignUp: !newPeople,
          // Keyed, because a plain hash of six digits is guessed in a moment.
          storeOTP: {
            hash: async (otp) => createHmac('sha256', emailCodeKey).update(otp).digest('base64url'),
          },
          otpLength: 6,
          expiresIn: otpExpiresInSeconds,
          allowedAttempts: otpAllowedAttempts,
          async sendVerificationOTP({ email, otp, type }) {
            if (type !== 'sign-in') return;
            const minutes = Math.max(1, Math.round(otpExpiresInSeconds / 60));
            try {
              await options.emailAdapter.send({
                to: email,
                subject: `Your ${issuer} sign-in code`,
                text: `Your ${issuer} sign-in code is ${otp}. It expires in ${minutes} minutes.`,
              });
            } catch (err) {
              // Never differentiate known vs unknown emails or leak mail details (L-039, L-069).
              // The provider's number is safe, and says why: 401 the key, 403 the account.
              serviceLogger.error('auth.otp_send_failed', {
                errorCode: 'SERVICE_UNAVAILABLE',
                ...(err instanceof EmailNotSentError && err.status !== undefined
                  ? { status: err.status }
                  : {}),
              });
            }
          },
        }),
        twoFactor({
          allowPasswordless: true,
          issuer,
          totpOptions: { digits: TOTP_DIGITS, period: TOTP_PERIOD_SECONDS },
          accountLockout: {
            enabled: true,
            maxFailedAttempts: twoFactorMaxFailedAttempts,
            durationSeconds: twoFactorLockoutSeconds,
          },
        }),
      ],
      // Better Auth's built-in logger can print emails/messages; keep it completely off (L-039).
      logger: { disabled: true },
      // Enforce per-route rate limits using cf-connecting-ip (L-132).
      rateLimit: { enabled: false },
    });

  try {
    authDb = options.authDb ?? openDatabase(options.authDatabaseUrl, { max: poolMax });
    const betterAuthDb = drizzle(betterAuthPool);
    auth = createBetterAuthInstance(betterAuthDb);
    signupAuth = createBetterAuthInstance(betterAuthDb, true);
  } catch (err) {
    void betterAuthPool.end().catch(() => undefined);
    if (ownsAuthDb && authDb !== undefined) {
      void authDb.close().catch(() => undefined);
    }
    throw err;
  }

  const db = authDb;

  async function loadUserTenants(userId: string): Promise<readonly AuthTenantSummary[]> {
    return db.withUser({ userId }, async (tx) => {
      const rows = await tx
        .select({
          id: control.tenants.id,
          name: control.tenants.name,
          status: control.tenants.status,
        })
        .from(control.tenants)
        .innerJoin(control.tenantMembers, eq(control.tenantMembers.tenantId, control.tenants.id))
        .where(and(eq(control.tenantMembers.userId, userId), eq(control.tenants.status, 'active')));
      return rows;
    });
  }

  /**
   * Tells each of the owner's restaurants, in its activity log. That log is in the other database,
   * so one transaction cannot hold both (L-067). The change is already made and its answer holds
   * the only copy of the new sign-in, so a log that cannot be written must not lose it.
   */
  async function logForOwner(
    c: Context<StationEnv>,
    session: Pick<AuthSessionInfo, 'userId' | 'accountKind'>,
    action:
      | 'sign_in.ended_everywhere'
      | 'sign_in.two_step_on'
      | 'sign_in.two_step_off'
      | 'sign_in.recovery_codes_renewed',
  ): Promise<void> {
    const { dataDb } = options;
    if (dataDb === undefined || session.accountKind !== 'owner') return;
    const { userId } = session;
    const failed = (err: unknown) =>
      c.get('logger').error('http.error', {
        requestId: c.get('requestId'),
        errorCode: classifyError(err).code,
      });
    try {
      for (const { id: tenantId } of await loadUserTenants(userId)) {
        // One restaurant's log that cannot be written must not leave the others without theirs.
        try {
          await dataDb.withTenant({ tenantId }, (tx) =>
            recordActivity(tx, { kind: 'owner', tenantId, role: 'owner', userId }, { action }),
          );
        } catch (err) {
          failed(err);
        }
      }
    } catch (err) {
      failed(err);
    }
  }

  async function markShared(tx: Tx, sessionId: string): Promise<void> {
    await tx
      .update(control.authSessions)
      .set({ sharedDevice: true })
      .where(eq(control.authSessions.id, sessionId));
  }

  async function resolveSession(c: Context<StationEnv>): Promise<AuthSessionInfo | null> {
    let rawSession: Awaited<ReturnType<typeof auth.api.getSession>>;
    try {
      rawSession = await auth.api.getSession({
        headers: c.req.raw.headers,
        query: { disableRefresh: true },
      });
    } catch (err) {
      // Nobody is signed out because the server had no time to look.
      notTheirFault(err);
      return null;
    }
    if (rawSession === null) return null;

    const nowMs = wallNow();
    // Re-read authoritative flags from Postgres on every request.
    const row = await db.withoutTenant(async (tx) => {
      const rows = await tx
        .select({
          sessionId: control.authSessions.id,
          userId: control.authUsers.id,
          accountKind: control.authUsers.accountKind,
          twoFactorEnabled: control.authUsers.twoFactorEnabled,
          twoFactorVerified: control.authSessions.twoFactorVerified,
          activeTenantId: control.authSessions.activeTenantId,
          expiresAt: control.authSessions.expiresAt,
          createdAt: control.authSessions.createdAt,
          sharedDevice: control.authSessions.sharedDevice,
        })
        .from(control.authSessions)
        .innerJoin(control.authUsers, eq(control.authSessions.userId, control.authUsers.id))
        .where(eq(control.authSessions.id, rawSession.session.id))
        .limit(1);
      return rows[0];
    });
    if (row === undefined) return null;
    if (row.expiresAt.getTime() <= nowMs) return null;

    // Remembered on the server, because anyone at the device can delete its cookie.
    const sharedDevice = row.sharedDevice || isSharedDevice(c);
    if (sharedDevice && !row.sharedDevice) {
      await db.withoutTenant((tx) => markShared(tx, row.sessionId));
    }

    let verifiedActiveTenantId: string | null = null;
    if (row.activeTenantId !== null) {
      const activeTenantId = row.activeTenantId;
      const validTenant = await db.withUser({ userId: row.userId }, async (tx) => {
        const rows = await tx
          .select({ id: control.tenants.id })
          .from(control.tenants)
          .innerJoin(control.tenantMembers, eq(control.tenantMembers.tenantId, control.tenants.id))
          .where(
            and(
              eq(control.tenantMembers.userId, row.userId),
              eq(control.tenants.id, activeTenantId),
              eq(control.tenants.status, 'active'),
            ),
          )
          .limit(1);
        return rows[0]?.id ?? null;
      });
      verifiedActiveTenantId = validTenant;
    }

    return {
      sessionId: row.sessionId,
      userId: row.userId,
      accountKind: normalizeAccountKind(row.accountKind),
      twoFactorEnabled: row.twoFactorEnabled,
      twoFactorVerified: row.twoFactorVerified,
      activeTenantId: verifiedActiveTenantId,
      createdAt: row.createdAt,
      sharedDevice,
    };
  }

  const requireAuthSession: MiddlewareHandler<StationEnv> = async (c, next) => {
    const session = await resolveSession(c);
    if (session === null) {
      throw new AppError('UNAUTHORIZED');
    }
    if (!isSessionFullyVerified(session)) {
      throw new AppError('FORBIDDEN');
    }
    sessionStore.set(c.req.raw, session);
    await next();
  };

  async function issueRotatedSessionCookie(
    c: Context<StationEnv>,
    newToken: string,
  ): Promise<void> {
    const signature = await makeSignature(newToken, secret);
    const cookieHeader = buildSessionSetCookieHeader(
      `${newToken}.${encodeURIComponent(signature)}`,
      sessionExpiresInSeconds,
    );
    assertHostSetCookieHeader(cookieHeader);
    c.header('Set-Cookie', cookieHeader, { append: true });
  }

  /**
   * The second step: `confirm` turns it on, `verify` passes it with the authenticator, and
   * `recover` passes it with a recovery code. A recovery code means the authenticator is lost, so
   * it also turns that authenticator off; an admin must then set up a new one straight away.
   * `renew` is for someone signed in who never saved their recovery codes: the authenticator's code
   * once more, and the old recovery codes stop working.
   */
  async function passSecondStep(
    c: Context<StationEnv>,
    mode: 'confirm' | 'verify' | 'recover' | 'renew',
  ): Promise<Response> {
    const { code } = await readJson(
      c,
      mode === 'recover' ? recoveryCodeBodySchema : totpCodeBodySchema,
    );
    const session = await resolveSession(c);
    if (session === null) {
      throw new AppError('UNAUTHORIZED');
    }
    if (mode === 'confirm' && session.twoFactorEnabled) {
      throw new AppError('FORBIDDEN');
    }
    if (mode !== 'confirm' && !session.twoFactorEnabled) {
      throw new AppError('FORBIDDEN');
    }

    const requestNowMs = wallNow();
    if (mode === 'confirm') assertMayTurnOnTwoStep(session, requestNowMs);
    // The codes must not be shown on a till, or to someone who has not passed the second step.
    if (mode === 'renew' && (session.sharedDevice || !isSessionFullyVerified(session))) {
      throw new AppError('FORBIDDEN');
    }
    const requestNow = new Date(requestNowMs);
    const expiryNow = new Date(Math.max(Date.now(), requestNowMs));
    const newExpiresAt = new Date(expiryNow.getTime() + sessionExpiresInSeconds * 1000);
    const logger = c.get('logger');
    const requestId = c.get('requestId');

    type TotpOutcome =
      | { readonly ok: true; readonly newToken: string }
      | { readonly ok: true; readonly recoveryCodes: readonly string[] }
      | {
          readonly ok: false;
          readonly reason: 'forbidden' | 'missing' | 'replay' | 'invalid' | 'locked';
          readonly retryAfterSeconds?: number;
        };

    const outcome: TotpOutcome = await db.withoutTenant(async (tx) => {
      // Consistent lock order everywhere: auth_users -> auth_two_factors -> auth_sessions.
      const userQuery = tx
        .select({
          id: control.authUsers.id,
          twoFactorEnabled: control.authUsers.twoFactorEnabled,
        })
        .from(control.authUsers)
        .where(eq(control.authUsers.id, session.userId));
      const userRows =
        mode === 'verify' ? await userQuery.for('share') : await userQuery.for('update');
      const userRow = userRows[0];
      if (userRow === undefined) {
        return { ok: false, reason: 'invalid' };
      }
      if (mode === 'confirm' && userRow.twoFactorEnabled) {
        return { ok: false, reason: 'forbidden' };
      }
      if (mode !== 'confirm' && !userRow.twoFactorEnabled) {
        return { ok: false, reason: 'forbidden' };
      }

      // Lock the user's two-factor row before checking attempts or step (L-076).
      const rows = await tx
        .select({
          id: control.authTwoFactors.id,
          secret: control.authTwoFactors.secret,
          recoveryHashes: control.authTwoFactors.backupCodes,
          verified: control.authTwoFactors.verified,
          failedVerificationCount: control.authTwoFactors.failedVerificationCount,
          lockedUntil: control.authTwoFactors.lockedUntil,
          lastUsedStep: control.authTwoFactors.lastUsedStep,
        })
        .from(control.authTwoFactors)
        .where(eq(control.authTwoFactors.userId, session.userId))
        .for('update');

      const record = rows[0];
      if (record === undefined) {
        return { ok: false, reason: 'missing' };
      }
      if (mode === 'confirm' && record.verified) {
        return { ok: false, reason: 'forbidden' };
      }
      if (mode !== 'confirm' && !record.verified) {
        return { ok: false, reason: 'missing' };
      }

      let currentFailures = record.failedVerificationCount;
      if (record.lockedUntil !== null) {
        if (record.lockedUntil.getTime() > requestNowMs) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((record.lockedUntil.getTime() - requestNowMs) / 1000),
          );
          return { ok: false, reason: 'locked', retryAfterSeconds };
        }
        // Expired lock: reset counter before counting this attempt.
        currentFailures = 0;
        await tx
          .update(control.authTwoFactors)
          .set({ failedVerificationCount: 0, lockedUntil: null, updatedAt: requestNow })
          .where(eq(control.authTwoFactors.id, record.id));
      }

      let matchedStep: bigint | null = null;
      let correct: boolean;
      if (mode === 'recover') {
        const hash = hashRecoveryCode(session.userId, code);
        correct = record.recoveryHashes.split(' ').some((known) => sameHash(known, hash));
      } else {
        let decryptedSecret: string;
        try {
          decryptedSecret = await symmetricDecrypt({ key: secret, data: record.secret });
        } catch {
          return { ok: false, reason: 'invalid' };
        }
        matchedStep = matchTotpStep(decryptedSecret, code, {
          nowMs: requestNowMs,
          periodSeconds: TOTP_PERIOD_SECONDS,
          digits: TOTP_DIGITS,
          window: TOTP_WINDOW,
        });
        correct = matchedStep !== null;
      }

      if (!correct) {
        const nextFailures = currentFailures + 1;
        const shouldLock = nextFailures >= twoFactorMaxFailedAttempts;
        await tx
          .update(control.authTwoFactors)
          .set({
            failedVerificationCount: nextFailures,
            lockedUntil: shouldLock
              ? new Date(requestNowMs + twoFactorLockoutSeconds * 1000)
              : null,
            updatedAt: requestNow,
          })
          .where(eq(control.authTwoFactors.id, record.id));
        return shouldLock
          ? { ok: false, reason: 'locked', retryAfterSeconds: twoFactorLockoutSeconds }
          : { ok: false, reason: 'invalid' };
      }

      // Reject codes from the current or any earlier already-used time step.
      if (
        matchedStep !== null &&
        record.lastUsedStep !== null &&
        matchedStep <= record.lastUsedStep
      ) {
        return { ok: false, reason: 'replay' };
      }

      // Taken first, so signed-out or expired sessions are never resurrected.
      const isCurrent = and(
        eq(control.authSessions.id, session.sessionId),
        gt(control.authSessions.expiresAt, expiryNow),
      );
      if (mode === 'renew') {
        const [current] = await tx
          .select({ id: control.authSessions.id })
          .from(control.authSessions)
          .where(isCurrent)
          .for('share');
        if (current === undefined) return { ok: false, reason: 'invalid' };
        const { recoveryCodes, recoveryHashes } = makeRecoveryCodes(session.userId);
        await tx
          .update(control.authTwoFactors)
          .set({
            backupCodes: recoveryHashes,
            failedVerificationCount: 0,
            lockedUntil: null,
            lastUsedStep: matchedStep,
            updatedAt: requestNow,
          })
          .where(eq(control.authTwoFactors.id, record.id));
        return { ok: true, recoveryCodes };
      }

      const kept = {
        ipAddress: control.authSessions.ipAddress,
        userAgent: control.authSessions.userAgent,
        createdAt: control.authSessions.createdAt,
        sharedDevice: control.authSessions.sharedDevice,
      };
      // The answer to `confirm` holds the only copy of the new sign-in. If it is lost, the browser
      // still has the old one, so that one stays for a few minutes, good only for the second step.
      const lostAnswerEnds = new Date(expiryNow.getTime() + LOST_ANSWER_MINUTES * 60_000);
      const [oldSession] =
        mode === 'confirm'
          ? await tx
              .update(control.authSessions)
              .set({ twoFactorVerified: false, expiresAt: lostAnswerEnds, updatedAt: expiryNow })
              .where(isCurrent)
              .returning(kept)
          : await tx.delete(control.authSessions).where(isCurrent).returning(kept);
      if (oldSession === undefined) {
        return { ok: false, reason: 'invalid' };
      }

      // Turning the second step on or off ends every other sign-in of this person.
      if (mode !== 'verify') {
        await tx
          .delete(control.authSessions)
          .where(
            and(
              eq(control.authSessions.userId, session.userId),
              ne(control.authSessions.id, session.sessionId),
            ),
          );
      }

      const newToken = randomBytes(24).toString('base64url');
      await tx.insert(control.authSessions).values({
        id: randomUUID(),
        userId: session.userId,
        token: newToken,
        expiresAt: newExpiresAt,
        ipAddress: oldSession.ipAddress,
        userAgent: oldSession.userAgent,
        twoFactorVerified: true,
        // Still the same person here, so the restaurant they chose stays chosen: without one the
        // staff app takes them for signed out. `resolveSession` just checked that it is theirs, and
        // does so again on every request.
        activeTenantId: session.activeTenantId,
        // Keeps the time of the email code. Anyone at a forgotten sign-in can add their own
        // authenticator and use it, so its codes do not make the sign-in new.
        createdAt: oldSession.createdAt,
        sharedDevice: oldSession.sharedDevice,
        updatedAt: expiryNow,
      });
      if (mode === 'recover') {
        await tx.delete(control.authTwoFactors).where(eq(control.authTwoFactors.id, record.id));
      } else {
        await tx
          .update(control.authTwoFactors)
          .set({
            verified: true,
            failedVerificationCount: 0,
            lockedUntil: null,
            lastUsedStep: matchedStep,
            updatedAt: requestNow,
          })
          .where(eq(control.authTwoFactors.id, record.id));
      }
      if (mode !== 'verify') {
        await tx
          .update(control.authUsers)
          .set({ twoFactorEnabled: mode === 'confirm', updatedAt: expiryNow })
          .where(eq(control.authUsers.id, session.userId));
      }

      return { ok: true, newToken };
    });

    if (!outcome.ok) {
      if (outcome.reason === 'forbidden') {
        throw new AppError('FORBIDDEN');
      }
      if (outcome.reason === 'locked') {
        logger.warn('auth.totp_locked', { requestId, status: 429 });
        throw new AppError('RATE_LIMITED', {
          retryAfterSeconds: outcome.retryAfterSeconds ?? twoFactorLockoutSeconds,
        });
      }
      if (outcome.reason === 'replay') {
        logger.warn('auth.totp_replay_blocked', { requestId, status: 401 });
        throw new AppError('UNAUTHORIZED');
      }
      logger.warn(FAILED_EVENTS[mode], { requestId, status: 401 });
      throw new AppError('UNAUTHORIZED');
    }

    if ('recoveryCodes' in outcome) {
      logger.info(PASSED_EVENTS.renew, { requestId, status: 200 });
      await logForOwner(c, session, 'sign_in.recovery_codes_renewed');
      return c.json({ recoveryCodes: outcome.recoveryCodes });
    }

    await issueRotatedSessionCookie(c, outcome.newToken);
    logger.info(PASSED_EVENTS[mode], { requestId, status: 200 });
    const twoFactorEnabled = mode !== 'recover';
    if (mode !== 'verify') {
      await logForOwner(
        c,
        session,
        twoFactorEnabled ? 'sign_in.two_step_on' : 'sign_in.two_step_off',
      );
    }
    if (isAdminSetupRequired({ accountKind: session.accountKind, twoFactorEnabled })) {
      return c.json({ status: 'two_factor_setup_required', twoFactorSetupRequired: true });
    }
    return c.json({
      status: 'signed_in',
      twoFactorEnabled,
      user: {
        id: session.userId,
        accountKind: session.accountKind,
      },
      tenants: await loadUserTenants(session.userId),
    });
  }

  /** For a lost phone: ends every email sign-in of this person, on every browser. */
  async function endAllSessions(userId: string): Promise<void> {
    await db.withoutTenant(async (tx) => {
      // The same lock as the second step takes, so a code entered right now cannot save a sign-in.
      await tx
        .select({ id: control.authUsers.id })
        .from(control.authUsers)
        .where(eq(control.authUsers.id, userId))
        .for('update');
      await tx.delete(control.authSessions).where(eq(control.authSessions.userId, userId));
    });
  }

  async function endSession(c: Context<StationEnv>): Promise<void> {
    try {
      const session = await resolveSession(c);
      if (session !== null) {
        await db.withoutTenant(async (tx) => {
          await tx
            .delete(control.authSessions)
            .where(eq(control.authSessions.id, session.sessionId));
        });
      }
      const res = await auth.api.signOut({
        headers: c.req.raw.headers,
        returnHeaders: true,
      });
      const setCookies = res.headers.getSetCookie();
      if (setCookies.length > 0) {
        copyVerifiedSetCookies(res.headers, (name, value) =>
          c.header(name, value, { append: true }),
        );
        const clearedNames = new Set(setCookies.map((h) => h.split('=', 1)[0] ?? ''));
        for (const cookieName of Object.values(AUTH_COOKIE_NAMES)) {
          if (!clearedNames.has(cookieName)) {
            c.header('Set-Cookie', buildClearCookieHeader(cookieName), { append: true });
          }
        }
      } else {
        clearAuthCookies(c);
      }
    } catch {
      // Whatever the database does, the browser forgets it: this may be a till that others use.
      clearAuthCookies(c);
    }
  }

  function ipLimiter(prefix: string, defaultLimit: number, override?: RateLimitOptions) {
    return createRateLimiter({
      keyPrefix: prefix,
      limit: defaultLimit,
      windowMs: 60_000,
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...override,
    });
  }

  function mount(app: Hono<StationEnv>): void {
    const rl = options.rateLimits;
    const otpSendEmailLimiter = createKeyedLimiter({
      prefix: 'auth:otp_send_email',
      limit: rl?.otpSendEmail?.limit ?? 3,
      windowMs: rl?.otpSendEmail?.windowMs ?? 300_000,
      now: monotonicNow,
    });
    const otpVerifyEmailLimiter = createKeyedLimiter({
      prefix: 'auth:otp_verify_email',
      limit: rl?.otpVerifyEmail?.limit ?? 5,
      windowMs: rl?.otpVerifyEmail?.windowMs ?? 300_000,
      now: monotonicNow,
    });
    // Signup sends mail to any address, so it has limits of its own for each day.
    const signupDay = (prefix: string, set: RateLimitOptions | undefined, limit: number) =>
      createKeyedLimiter({
        prefix,
        limit: set?.limit ?? limit,
        windowMs: set?.windowMs ?? 24 * 60 * 60_000,
        now: monotonicNow,
      });
    const signupByNetwork = signupDay('auth:signup_day_ip', rl?.signupSendNetwork, 10);
    const signupByAddress = signupDay('auth:signup_day_email', rl?.signupSendAddress, 10);
    const signupAll = signupDay('auth:signup_day_all', rl?.signupSendAll, 150);

    /**
     * Only a code that is about to be sent is counted, so that refused calls use up nothing. The
     * total comes last: what one network or one address was refused does not count towards it.
     */
    const countSignupMail = (c: Context<StationEnv>, email: string): void => {
      for (const check of [
        () => signupByNetwork(clientAddress(c)),
        () => signupByAddress(email),
        () => {
          const all = signupAll('all');
          // Said once per window, so that the team learns signup is closed without flooding logs.
          if (all.justExceeded) {
            c.get('logger').warn('auth.signup_limit_reached', { requestId: c.get('requestId') });
          }
          return all;
        },
      ]) {
        const { allowed, retryAfterSeconds } = check();
        if (!allowed) throw new AppError('RATE_LIMITED', { retryAfterSeconds });
      }
    };

    const sendCode =
      (instance: typeof auth, count?: typeof countSignupMail) => async (c: Context<StationEnv>) => {
        const body = await readJson(c, emailBodySchema);
        const emailCheck = otpSendEmailLimiter(body.email);
        if (!emailCheck.allowed) {
          throw new AppError('RATE_LIMITED', { retryAfterSeconds: emailCheck.retryAfterSeconds });
        }
        count?.(c, body.email);
        const logger = c.get('logger');
        const requestId = c.get('requestId');
        logger.info('auth.otp_send_requested', { requestId, status: 200 });
        try {
          await instance.api.sendVerificationOTP({
            body: { email: body.email, type: 'sign-in' },
            headers: c.req.raw.headers,
          });
        } catch {
          // Never differentiate known vs unknown emails, even on mail provider errors (L-069).
          logger.error('auth.otp_send_failed', {
            requestId,
            errorCode: 'SERVICE_UNAVAILABLE',
          });
        }
        return c.json({ ok: true }, 200);
      };

    const verifyCode = (instance: typeof auth) => async (c: Context<StationEnv>) => {
      const body = await readJson(c, verifyOtpBodySchema);
      const emailCheck = otpVerifyEmailLimiter(body.email);
      if (!emailCheck.allowed) {
        throw new AppError('RATE_LIMITED', { retryAfterSeconds: emailCheck.retryAfterSeconds });
      }
      const logger = c.get('logger');
      const requestId = c.get('requestId');

      let result: { headers: Headers; response: { token: string } };
      try {
        result = await instance.api.signInEmailOTP({
          body: { email: body.email, otp: body.otp },
          headers: c.req.raw.headers,
          returnHeaders: true,
        });
      } catch (err) {
        // A right code is not called wrong because the server had no time to look.
        notTheirFault(err);
        logger.warn('auth.otp_verify_failed', { requestId, status: 401 });
        throw new AppError('UNAUTHORIZED');
      }

      const verifyOutcome = await db.withoutTenant(async (tx) => {
        // Share-lock auth_users and update two_factor_verified in one transaction so a
        // concurrent two-factor/confirm cannot race with owner passwordless auto-verification.
        const rows = await tx
          .select({
            id: control.authUsers.id,
            accountKind: control.authUsers.accountKind,
            twoFactorEnabled: control.authUsers.twoFactorEnabled,
            sessionId: control.authSessions.id,
          })
          .from(control.authSessions)
          .innerJoin(control.authUsers, eq(control.authSessions.userId, control.authUsers.id))
          .where(eq(control.authSessions.token, result.response.token))
          .for('share', { of: control.authUsers })
          .limit(1);
        const userRecord = rows[0];
        if (userRecord === undefined) return null;
        if (isSharedDevice(c)) await markShared(tx, userRecord.sessionId);

        const accountKind = normalizeAccountKind(userRecord.accountKind);
        if (accountKind === 'admin' && !userRecord.twoFactorEnabled) {
          return { state: 'two_factor_setup_required' as const, id: userRecord.id, accountKind };
        }
        if (userRecord.twoFactorEnabled) {
          return { state: 'two_factor_required' as const, id: userRecord.id, accountKind };
        }
        await tx
          .update(control.authSessions)
          .set({ twoFactorVerified: true, updatedAt: new Date(Math.max(Date.now(), wallNow())) })
          .where(eq(control.authSessions.id, userRecord.sessionId));
        return { state: 'signed_in' as const, id: userRecord.id, accountKind };
      });

      if (verifyOutcome === null) {
        logger.warn('auth.otp_verify_failed', { requestId, status: 401 });
        throw new AppError('UNAUTHORIZED');
      }

      // Only emit verified __Host- Set-Cookie headers after authoritative DB state is committed.
      copyVerifiedSetCookies(result.headers, (name, value) =>
        c.header(name, value, { append: true }),
      );
      logger.info('auth.otp_verify_succeeded', { requestId, status: 200 });

      // L-047, L-140: enforce authenticator step after email-code sign-in.
      if (verifyOutcome.state === 'two_factor_setup_required') {
        return c.json({
          status: 'two_factor_setup_required',
          twoFactorSetupRequired: true,
        });
      }
      if (verifyOutcome.state === 'two_factor_required') {
        return c.json({
          status: 'two_factor_required',
          twoFactorRedirect: true,
        });
      }

      const tenants = await loadUserTenants(verifyOutcome.id);
      return c.json({
        status: 'signed_in',
        twoFactorEnabled: false,
        twoFactorOffered: !isSharedDevice(c),
        user: { id: verifyOutcome.id, accountKind: verifyOutcome.accountKind },
        tenants,
      });
    };

    app.post(
      '/api/auth/email-otp/send',
      ipLimiter('auth:otp_send_ip', 5, rl?.otpSendIp),
      sendCode(auth),
    );
    app.post(
      '/api/auth/email-otp/verify',
      ipLimiter('auth:otp_verify_ip', 10, rl?.otpVerifyIp),
      verifyCode(auth),
    );
    // Signup: the same, and an address nobody has gets a sign-in once it shows the code. Anyone can
    // make these send mail to any address, so they cannot use up what sign-in may send in a day.
    app.post(
      '/api/auth/signup/send',
      ipLimiter('auth:signup_send_ip', 5, rl?.otpSendIp),
      sendCode(signupAuth, countSignupMail),
    );
    app.post(
      '/api/auth/signup/verify',
      ipLimiter('auth:signup_verify_ip', 10, rl?.otpVerifyIp),
      verifyCode(signupAuth),
    );

    app.post(
      '/api/auth/two-factor/setup',
      ipLimiter('auth:totp_setup_ip', 5, rl?.totpSetupIp),
      async (c) => {
        const session = await resolveSession(c);
        if (session === null) {
          throw new AppError('UNAUTHORIZED');
        }
        if (session.twoFactorEnabled) {
          throw new AppError('FORBIDDEN');
        }

        const requestNowMs = wallNow();
        assertMayTurnOnTwoStep(session, requestNowMs);
        const requestNow = new Date(requestNowMs);
        const logger = c.get('logger');
        const requestId = c.get('requestId');

        type SetupOutcome =
          | {
              readonly ok: true;
              readonly totpURI: string;
              readonly recoveryCodes: readonly string[];
            }
          | {
              readonly ok: false;
              readonly reason: 'forbidden' | 'locked';
              readonly retryAfterSeconds?: number;
            };

        const setupOutcome: SetupOutcome = await db.withoutTenant(async (tx) => {
          // Lock auth_users -> auth_two_factors so setup cannot bypass lockout or race confirm.
          const userRows = await tx
            .select({
              id: control.authUsers.id,
              email: control.authUsers.email,
              twoFactorEnabled: control.authUsers.twoFactorEnabled,
            })
            .from(control.authUsers)
            .where(eq(control.authUsers.id, session.userId))
            .for('update');
          const userRow = userRows[0];
          if (userRow === undefined || userRow.twoFactorEnabled) {
            return { ok: false, reason: 'forbidden' };
          }

          const existingRows = await tx
            .select({
              id: control.authTwoFactors.id,
              verified: control.authTwoFactors.verified,
              lockedUntil: control.authTwoFactors.lockedUntil,
            })
            .from(control.authTwoFactors)
            .where(eq(control.authTwoFactors.userId, session.userId))
            .for('update');
          const existing = existingRows[0];

          if (existing !== undefined) {
            if (existing.verified) {
              return { ok: false, reason: 'forbidden' };
            }
            if (existing.lockedUntil !== null && existing.lockedUntil.getTime() > requestNowMs) {
              const retryAfterSeconds = Math.max(
                1,
                Math.ceil((existing.lockedUntil.getTime() - requestNowMs) / 1000),
              );
              return { ok: false, reason: 'locked', retryAfterSeconds };
            }
          }

          const base32Secret = encodeBase32(randomBytes(TOTP_SECRET_BYTES));
          const encryptedSecret = await symmetricEncrypt({
            key: secret,
            data: `base32:${base32Secret}`,
          });
          const { recoveryCodes, recoveryHashes } = makeRecoveryCodes(session.userId);

          if (existing !== undefined) {
            const lockExpired =
              existing.lockedUntil !== null && existing.lockedUntil.getTime() <= requestNowMs;
            // Preserve failedVerificationCount and lockedUntil across re-setup unless lock expired.
            await tx
              .update(control.authTwoFactors)
              .set({
                secret: encryptedSecret,
                backupCodes: recoveryHashes,
                verified: false,
                lastUsedStep: null,
                ...(lockExpired ? { failedVerificationCount: 0, lockedUntil: null } : {}),
                updatedAt: requestNow,
              })
              .where(eq(control.authTwoFactors.id, existing.id));
          } else {
            await tx.insert(control.authTwoFactors).values({
              id: randomUUID(),
              userId: session.userId,
              secret: encryptedSecret,
              backupCodes: recoveryHashes,
              verified: false,
              failedVerificationCount: 0,
              lockedUntil: null,
              lastUsedStep: null,
              createdAt: requestNow,
              updatedAt: requestNow,
            });
          }

          return {
            ok: true,
            totpURI: buildTotpUri(issuer, userRow.email, base32Secret),
            recoveryCodes,
          };
        });

        if (!setupOutcome.ok) {
          if (setupOutcome.reason === 'locked') {
            logger.warn('auth.totp_locked', { requestId, status: 429 });
            throw new AppError('RATE_LIMITED', {
              retryAfterSeconds: setupOutcome.retryAfterSeconds ?? twoFactorLockoutSeconds,
            });
          }
          throw new AppError('FORBIDDEN');
        }

        logger.info('auth.totp_setup', { requestId, status: 200 });
        // Shown once. They start to work when the authenticator is confirmed.
        return c.json({
          totpURI: setupOutcome.totpURI,
          recoveryCodes: setupOutcome.recoveryCodes,
        });
      },
    );

    app.post(
      '/api/auth/two-factor/confirm',
      ipLimiter('auth:totp_confirm_ip', 10, rl?.totpConfirmIp),
      (c) => passSecondStep(c, 'confirm'),
    );

    app.post(
      '/api/auth/two-factor/verify-totp',
      ipLimiter('auth:totp_verify_ip', 10, rl?.totpVerifyIp),
      (c) => passSecondStep(c, 'verify'),
    );

    app.post('/api/auth/two-factor/recover', ipLimiter('auth:recover_ip', 10, rl?.recoverIp), (c) =>
      passSecondStep(c, 'recover'),
    );

    app.post(
      '/api/auth/two-factor/recovery-codes',
      ipLimiter('auth:recovery_codes_ip', 10, rl?.recoveryCodesIp),
      (c) => passSecondStep(c, 'renew'),
    );

    app.get('/api/auth/session', async (c) => {
      const session = await resolveSession(c);
      if (session === null) {
        throw new AppError('UNAUTHORIZED');
      }
      if (!isSessionFullyVerified(session)) {
        const pendingStatus = isAdminSetupRequired(session)
          ? 'two_factor_setup_required'
          : 'two_factor_required';
        return c.json({
          authenticated: true,
          twoFactorVerified: false,
          status: pendingStatus,
          twoFactorEnabled: session.twoFactorEnabled,
          user: { id: session.userId, accountKind: session.accountKind },
        });
      }
      const tenants = await loadUserTenants(session.userId);
      return c.json({
        authenticated: true,
        twoFactorVerified: true,
        status: 'signed_in',
        twoFactorEnabled: session.twoFactorEnabled,
        twoFactorOffered: !session.twoFactorEnabled && !session.sharedDevice,
        activeTenantId: session.activeTenantId,
        user: { id: session.userId, accountKind: session.accountKind },
        tenants,
      });
    });

    app.post(
      '/api/auth/select-tenant',
      ipLimiter('auth:select_tenant_ip', 20, rl?.selectTenantIp),
      async (c) => {
        const body = await readJson(c, selectTenantBodySchema);
        const session = await resolveSession(c);
        if (session === null) {
          throw new AppError('UNAUTHORIZED');
        }
        if (!isSessionFullyVerified(session)) {
          throw new AppError('FORBIDDEN');
        }

        // Verify membership + active status and update auth_sessions in one withUser transaction.
        const tenant = await db.withUser({ userId: session.userId }, async (tx) => {
          const rows = await tx
            .select({
              id: control.tenants.id,
              name: control.tenants.name,
              status: control.tenants.status,
            })
            .from(control.tenants)
            .innerJoin(
              control.tenantMembers,
              eq(control.tenantMembers.tenantId, control.tenants.id),
            )
            .where(
              and(
                eq(control.tenantMembers.userId, session.userId),
                eq(control.tenants.id, body.tenantId),
                eq(control.tenants.status, 'active'),
              ),
            )
            .limit(1);
          const found = rows[0];
          if (found === undefined) return null;

          const updated = await tx
            .update(control.authSessions)
            .set({ activeTenantId: found.id, updatedAt: new Date(Math.max(Date.now(), wallNow())) })
            .where(
              and(
                eq(control.authSessions.id, session.sessionId),
                eq(control.authSessions.userId, session.userId),
              ),
            )
            .returning({ id: control.authSessions.id });
          if (updated.length === 0) return 'session_missing' as const;
          return found;
        });

        if (tenant === 'session_missing') {
          throw new AppError('UNAUTHORIZED');
        }
        if (tenant === null) {
          throw new AppError('FORBIDDEN');
        }

        c.get('logger').info('auth.tenant_selected', {
          requestId: c.get('requestId'),
          status: 200,
        });
        return c.json({ activeTenantId: tenant.id, tenant });
      },
    );

    app.post('/api/auth/sign-out', ipLimiter('auth:sign_out_ip', 20, rl?.signOutIp), async (c) => {
      await endSession(c);
      c.get('logger').info('auth.sign_out', {
        requestId: c.get('requestId'),
        status: 200,
      });
      return c.json({ ok: true });
    });

    // Works before the second step too, because the authenticator may be on the lost phone.
    app.post(
      '/api/auth/sign-out-everywhere',
      ipLimiter('auth:sign_out_everywhere_ip', 20, rl?.signOutIp),
      async (c) => {
        const session = await resolveSession(c);
        if (session === null) throw new AppError('UNAUTHORIZED');
        await endAllSessions(session.userId);
        await logForOwner(c, session, 'sign_in.ended_everywhere');
        clearAuthCookies(c);
        c.get('logger').info('auth.sign_out', { requestId: c.get('requestId'), status: 200 });
        return c.json({ ok: true });
      },
    );

    // Block every unallowlisted /api/auth/* route (L-068).
    app.all('/api/auth', () => {
      throw new AppError('NOT_FOUND');
    });
    app.all('/api/auth/*', () => {
      throw new AppError('NOT_FOUND');
    });
  }

  return {
    listBetterAuthApiKeys: () => Object.keys(auth.api).sort(),
    flushBackgroundTasks,
    requireAuthSession,
    readSession: async (c) => {
      const session = await resolveSession(c);
      return session !== null && isSessionFullyVerified(session) ? session : null;
    },
    endSession,
    mount,
    close: async () => {
      await flushBackgroundTasks();
      const errors: unknown[] = [];
      try {
        await betterAuthPool.end();
      } catch (err) {
        errors.push(err);
      }
      if (ownsAuthDb) {
        try {
          await db.close();
        } catch (err) {
          errors.push(err);
        }
      }
      if (errors.length > 0) {
        throw new AggregateError(errors, 'Failed to close auth resources');
      }
    },
  };
}
