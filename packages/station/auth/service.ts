import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { control, openDatabase, type Database } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { makeSignature, symmetricDecrypt } from 'better-auth/crypto';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import pg from 'pg';
import { z } from 'zod';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { parseAllowedOrigins } from '../src/origin';
import { createRateLimiter, type RateLimitOptions } from '../src/rate-limit';
import { readJson } from '../src/record-id';
import {
  assertHostSetCookieHeader,
  AUTH_COOKIE_NAMES,
  buildClearCookieHeader,
  buildSessionSetCookieHeader,
  copyVerifiedSetCookies,
  HOST_COOKIE_ATTRIBUTES,
} from './cookies';
import type { EmailAdapter } from './email';
import { matchTotpStep } from './totp';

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

const emailBodySchema = z.strictObject({
  email: z.string().trim().toLowerCase().max(320).pipe(z.email()),
});

const verifyOtpBodySchema = z.strictObject({
  email: z.string().trim().toLowerCase().max(320).pipe(z.email()),
  otp: z.string().regex(/^\d{6}$/),
});

const totpCodeBodySchema = z.strictObject({
  code: z.string().regex(/^\d{6}$/),
});

const selectTenantBodySchema = z.strictObject({
  tenantId: recordId,
});

export interface AuthRateLimitConfig {
  readonly otpSendIp?: RateLimitOptions;
  readonly otpSendEmail?: { readonly limit?: number; readonly windowMs?: number };
  readonly otpVerifyIp?: RateLimitOptions;
  readonly otpVerifyEmail?: { readonly limit?: number; readonly windowMs?: number };
  readonly totpSetupIp?: RateLimitOptions;
  readonly totpConfirmIp?: RateLimitOptions;
  readonly totpVerifyIp?: RateLimitOptions;
  readonly selectTenantIp?: RateLimitOptions;
  readonly signOutIp?: RateLimitOptions;
}

export interface AuthServiceOptions {
  /** Postgres URL for role `flicker_auth` on `flicker_control`. Better Auth gets its own Pool (L-043). */
  readonly authDatabaseUrl: string;
  /** Optional separate Database handle for `flicker_auth` (if omitted, one is opened and closed). */
  readonly authDb?: Database;
  /** High-entropy signing and encryption key (minimum 32 characters). */
  readonly secret: string;
  /** Canonical origin URL of the app serving `/api/auth/*` (e.g. `https://app.flicker.example.com`). */
  readonly baseUrl: string;
  readonly trustedOrigins: readonly string[];
  readonly allowLoopbackHttp?: boolean;
  readonly emailAdapter: EmailAdapter;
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
}

export interface AuthService {
  /** Exposes Better Auth's API key list strictly for the L-068 manifest test. */
  listBetterAuthApiKeys(): readonly string[];
  /** Middleware requiring a valid session whose second factor step is complete. */
  readonly requireAuthSession: MiddlewareHandler<StationEnv>;
  /** Mounts only the explicit allowlisted `/api/auth/*` routes and blocks all others with 404. */
  mount(app: Hono<StationEnv>): void;
  close(): Promise<void>;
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

  return (rawIdentifier: string): { allowed: boolean; retryAfterSeconds: number } => {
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
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  };
}

function clearAuthCookies(c: Context<StationEnv>): void {
  c.header('Set-Cookie', buildClearCookieHeader(AUTH_COOKIE_NAMES.sessionToken), { append: true });
  c.header('Set-Cookie', buildClearCookieHeader(AUTH_COOKIE_NAMES.sessionData), { append: true });
  c.header('Set-Cookie', buildClearCookieHeader(AUTH_COOKIE_NAMES.dontRemember), { append: true });
}

function normalizeAccountKind(raw: string): control.AccountKind {
  return raw === 'admin' ? 'admin' : 'owner';
}

function isUniqueViolation(err: unknown): boolean {
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur !== null && typeof cur === 'object'; i++) {
    if ((cur as { code?: unknown }).code === '23505') return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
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
  const now = options.now ?? (() => Date.now());
  const poolMax = options.poolMax ?? 5;

  // Better Auth gets its own pg.Pool and Drizzle instance (L-043).
  const betterAuthPool = new pg.Pool({
    connectionString: options.authDatabaseUrl,
    max: poolMax,
    connectionTimeoutMillis: 5_000,
  });
  betterAuthPool.on('error', () => undefined);
  betterAuthPool.on('connect', (client) => void client.on('error', () => undefined));

  const betterAuthDb = drizzle(betterAuthPool);

  const ownsAuthDb = options.authDb === undefined;
  const authDb = options.authDb ?? openDatabase(options.authDatabaseUrl, { max: poolMax });

  const auth = betterAuth({
    secret,
    baseURL: options.baseUrl,
    trustedOrigins,
    database: drizzleAdapter(betterAuthDb, {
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
        disableSignUp: true,
        storeOTP: 'hashed',
        otpLength: 6,
        expiresIn: otpExpiresInSeconds,
        allowedAttempts: otpAllowedAttempts,
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== 'sign-in') return;
          const minutes = Math.max(1, Math.round(otpExpiresInSeconds / 60));
          await options.emailAdapter.send({
            to: email,
            subject: 'Your Flicker sign-in code',
            text: `Your Flicker sign-in code is ${otp}. It expires in ${minutes} minutes.`,
          });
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

  async function loadUserTenants(userId: string): Promise<readonly AuthTenantSummary[]> {
    return authDb.withUser({ userId }, async (tx) => {
      const rows = await tx
        .select({
          id: control.tenants.id,
          name: control.tenants.name,
          status: control.tenants.status,
        })
        .from(control.tenants);
      return rows;
    });
  }

  async function resolveSession(c: Context<StationEnv>): Promise<AuthSessionInfo | null> {
    let rawSession: Awaited<ReturnType<typeof auth.api.getSession>>;
    try {
      rawSession = await auth.api.getSession({ headers: c.req.raw.headers });
    } catch {
      return null;
    }
    if (rawSession === null) return null;

    // Re-read authoritative flags from Postgres on every request.
    return authDb.withoutTenant(async (tx) => {
      const rows = await tx
        .select({
          sessionId: control.authSessions.id,
          userId: control.authUsers.id,
          accountKind: control.authUsers.accountKind,
          twoFactorEnabled: control.authUsers.twoFactorEnabled,
          twoFactorVerified: control.authSessions.twoFactorVerified,
          activeTenantId: control.authSessions.activeTenantId,
          expiresAt: control.authSessions.expiresAt,
        })
        .from(control.authSessions)
        .innerJoin(control.authUsers, eq(control.authSessions.userId, control.authUsers.id))
        .where(eq(control.authSessions.id, rawSession.session.id))
        .limit(1);
      const row = rows[0];
      if (row === undefined) return null;
      if (row.expiresAt.getTime() <= Date.now()) return null;
      return {
        sessionId: row.sessionId,
        userId: row.userId,
        accountKind: normalizeAccountKind(row.accountKind),
        twoFactorEnabled: row.twoFactorEnabled,
        twoFactorVerified: row.twoFactorVerified,
        activeTenantId: row.activeTenantId,
      };
    });
  }

  const requireAuthSession: MiddlewareHandler<StationEnv> = async (c, next) => {
    const session = await resolveSession(c);
    if (session === null) {
      throw new AppError('UNAUTHORIZED');
    }
    if (!session.twoFactorVerified) {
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

  async function verifyAndRotateTotp(
    c: Context<StationEnv>,
    mode: 'confirm' | 'verify',
  ): Promise<Response> {
    const body = await readJson(c, totpCodeBodySchema);
    const session = await resolveSession(c);
    if (session === null) {
      throw new AppError('UNAUTHORIZED');
    }
    if (mode === 'confirm' && session.twoFactorEnabled) {
      throw new AppError('FORBIDDEN');
    }
    if (mode === 'verify' && !session.twoFactorEnabled) {
      throw new AppError('FORBIDDEN');
    }

    const requestNowMs = now();
    const requestNow = new Date(requestNowMs);
    const wallNow = new Date();
    const newExpiresAt = new Date(wallNow.getTime() + sessionExpiresInSeconds * 1000);
    const logger = c.get('logger');
    const requestId = c.get('requestId');

    type TotpOutcome =
      | { readonly ok: true; readonly newToken: string }
      | {
          readonly ok: false;
          readonly reason: 'missing' | 'replay' | 'invalid' | 'locked';
          readonly retryAfterSeconds?: number;
        };

    const outcome: TotpOutcome = await authDb.withoutTenant(async (tx) => {
      // Lock the user's two-factor row before checking attempts or step (L-076).
      const rows = await tx
        .select({
          id: control.authTwoFactors.id,
          secret: control.authTwoFactors.secret,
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
        return { ok: false, reason: 'missing' };
      }
      if (mode === 'verify' && !record.verified) {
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

      let decryptedSecret: string;
      try {
        decryptedSecret = await symmetricDecrypt({ key: secret, data: record.secret });
      } catch {
        return { ok: false, reason: 'invalid' };
      }

      const matchedStep = matchTotpStep(decryptedSecret, body.code, {
        nowMs: requestNowMs,
        periodSeconds: TOTP_PERIOD_SECONDS,
        digits: TOTP_DIGITS,
        window: TOTP_WINDOW,
      });

      if (matchedStep === null) {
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
      if (record.lastUsedStep !== null && matchedStep <= record.lastUsedStep) {
        return { ok: false, reason: 'replay' };
      }

      const oldSessions = await tx
        .select({
          ipAddress: control.authSessions.ipAddress,
          userAgent: control.authSessions.userAgent,
        })
        .from(control.authSessions)
        .where(eq(control.authSessions.id, session.sessionId))
        .limit(1);
      const oldSession = oldSessions[0];
      if (oldSession === undefined) {
        return { ok: false, reason: 'invalid' };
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
        activeTenantId: null,
        createdAt: wallNow,
        updatedAt: wallNow,
      });
      await tx.delete(control.authSessions).where(eq(control.authSessions.id, session.sessionId));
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
      if (mode === 'confirm') {
        await tx
          .update(control.authUsers)
          .set({ twoFactorEnabled: true, updatedAt: wallNow })
          .where(eq(control.authUsers.id, session.userId));
      }

      return { ok: true, newToken };
    });

    if (!outcome.ok) {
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
      logger.warn(mode === 'confirm' ? 'auth.totp_confirm_failed' : 'auth.totp_verify_failed', {
        requestId,
        status: 401,
      });
      throw new AppError('UNAUTHORIZED');
    }

    await issueRotatedSessionCookie(c, outcome.newToken);
    const tenants = await loadUserTenants(session.userId);
    logger.info(mode === 'confirm' ? 'auth.totp_confirm_succeeded' : 'auth.totp_verify_succeeded', {
      requestId,
      status: 200,
    });
    return c.json({
      status: 'signed_in',
      twoFactorEnabled: true,
      user: {
        id: session.userId,
        accountKind: session.accountKind,
      },
      tenants,
    });
  }

  function ipLimiter(prefix: string, defaultLimit: number, override?: RateLimitOptions) {
    return createRateLimiter({
      keyPrefix: prefix,
      limit: defaultLimit,
      windowMs: 60_000,
      ...override,
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
  }

  function mount(app: Hono<StationEnv>): void {
    const rl = options.rateLimits;
    const otpSendEmailLimiter = createKeyedLimiter({
      prefix: 'auth:otp_send_email',
      limit: rl?.otpSendEmail?.limit ?? 3,
      windowMs: rl?.otpSendEmail?.windowMs ?? 300_000,
      now,
    });
    const otpVerifyEmailLimiter = createKeyedLimiter({
      prefix: 'auth:otp_verify_email',
      limit: rl?.otpVerifyEmail?.limit ?? 5,
      windowMs: rl?.otpVerifyEmail?.windowMs ?? 300_000,
      now,
    });

    app.post(
      '/api/auth/email-otp/send',
      ipLimiter('auth:otp_send_ip', 5, rl?.otpSendIp),
      async (c) => {
        const body = await readJson(c, emailBodySchema);
        const emailCheck = otpSendEmailLimiter(body.email);
        if (!emailCheck.allowed) {
          throw new AppError('RATE_LIMITED', { retryAfterSeconds: emailCheck.retryAfterSeconds });
        }
        const logger = c.get('logger');
        const requestId = c.get('requestId');
        logger.info('auth.otp_send_requested', { requestId, status: 200 });
        try {
          await auth.api.sendVerificationOTP({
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
      },
    );

    app.post(
      '/api/auth/email-otp/verify',
      ipLimiter('auth:otp_verify_ip', 10, rl?.otpVerifyIp),
      async (c) => {
        const body = await readJson(c, verifyOtpBodySchema);
        const emailCheck = otpVerifyEmailLimiter(body.email);
        if (!emailCheck.allowed) {
          throw new AppError('RATE_LIMITED', { retryAfterSeconds: emailCheck.retryAfterSeconds });
        }
        const logger = c.get('logger');
        const requestId = c.get('requestId');

        let result: { headers: Headers; response: { token: string } };
        try {
          result = await auth.api.signInEmailOTP({
            body: { email: body.email, otp: body.otp },
            headers: c.req.raw.headers,
            returnHeaders: true,
          });
        } catch {
          logger.warn('auth.otp_verify_failed', { requestId, status: 401 });
          throw new AppError('UNAUTHORIZED');
        }

        copyVerifiedSetCookies(result.headers, (name, value) =>
          c.header(name, value, { append: true }),
        );

        const userRecord = await authDb.withoutTenant(async (tx) => {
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
            .limit(1);
          return rows[0];
        });

        if (userRecord === undefined) {
          logger.error('auth.otp_verify_failed', { requestId, errorCode: 'INTERNAL_ERROR' });
          throw new AppError('INTERNAL_ERROR');
        }

        const accountKind = normalizeAccountKind(userRecord.accountKind);
        logger.info('auth.otp_verify_succeeded', { requestId, status: 200 });

        // L-047, L-140: enforce authenticator step after email-code sign-in.
        if (accountKind === 'admin' && !userRecord.twoFactorEnabled) {
          return c.json({
            status: 'two_factor_setup_required',
            twoFactorSetupRequired: true,
          });
        }

        if (userRecord.twoFactorEnabled) {
          return c.json({
            status: 'two_factor_required',
            twoFactorRedirect: true,
          });
        }

        await authDb.withoutTenant(async (tx) => {
          await tx
            .update(control.authSessions)
            .set({ twoFactorVerified: true, updatedAt: new Date() })
            .where(eq(control.authSessions.id, userRecord.sessionId));
        });
        const tenants = await loadUserTenants(userRecord.id);
        return c.json({
          status: 'signed_in',
          twoFactorEnabled: false,
          twoFactorOffered: true,
          user: { id: userRecord.id, accountKind },
          tenants,
        });
      },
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
        const logger = c.get('logger');
        const requestId = c.get('requestId');

        let setup: Awaited<ReturnType<typeof auth.api.enableTwoFactor>>;
        try {
          setup = await auth.api.enableTwoFactor({
            body: { method: 'totp' },
            headers: c.req.raw.headers,
          });
        } catch (err) {
          if (isUniqueViolation(err)) {
            throw new AppError('CONFLICT');
          }
          throw new AppError('FORBIDDEN');
        }
        if (setup.method !== 'totp') {
          throw new AppError('INTERNAL_ERROR');
        }

        await authDb.withoutTenant(async (tx) => {
          await tx
            .update(control.authTwoFactors)
            .set({ lastUsedStep: null, failedVerificationCount: 0, lockedUntil: null })
            .where(eq(control.authTwoFactors.userId, session.userId));
        });

        logger.info('auth.totp_setup', { requestId, status: 200 });
        return c.json({
          totpURI: setup.totpURI,
          backupCodes: setup.backupCodes,
        });
      },
    );

    app.post(
      '/api/auth/two-factor/confirm',
      ipLimiter('auth:totp_confirm_ip', 10, rl?.totpConfirmIp),
      (c) => verifyAndRotateTotp(c, 'confirm'),
    );

    app.post(
      '/api/auth/two-factor/verify-totp',
      ipLimiter('auth:totp_verify_ip', 10, rl?.totpVerifyIp),
      (c) => verifyAndRotateTotp(c, 'verify'),
    );

    app.get('/api/auth/session', async (c) => {
      const session = await resolveSession(c);
      if (session === null) {
        throw new AppError('UNAUTHORIZED');
      }
      if (!session.twoFactorVerified) {
        const pendingStatus =
          session.accountKind === 'admin' && !session.twoFactorEnabled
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
        twoFactorOffered: !session.twoFactorEnabled,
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
        if (!session.twoFactorVerified) {
          throw new AppError('FORBIDDEN');
        }

        const tenant = await authDb.withUser({ userId: session.userId }, async (tx) => {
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
              ),
            )
            .limit(1);
          return rows[0];
        });

        if (tenant === undefined) {
          throw new AppError('FORBIDDEN');
        }

        await authDb.withoutTenant(async (tx) => {
          await tx
            .update(control.authSessions)
            .set({ activeTenantId: tenant.id, updatedAt: new Date() })
            .where(eq(control.authSessions.id, session.sessionId));
        });

        c.get('logger').info('auth.tenant_selected', {
          requestId: c.get('requestId'),
          status: 200,
        });
        return c.json({ activeTenantId: tenant.id, tenant });
      },
    );

    app.post('/api/auth/sign-out', ipLimiter('auth:sign_out_ip', 20, rl?.signOutIp), async (c) => {
      const session = await resolveSession(c);
      if (session !== null) {
        await authDb.withoutTenant(async (tx) => {
          await tx
            .delete(control.authSessions)
            .where(eq(control.authSessions.id, session.sessionId));
        });
      }
      try {
        const res = await auth.api.signOut({
          headers: c.req.raw.headers,
          returnHeaders: true,
        });
        const setCookies = res.headers.getSetCookie();
        if (setCookies.length > 0) {
          copyVerifiedSetCookies(res.headers, (name, value) =>
            c.header(name, value, { append: true }),
          );
        } else {
          clearAuthCookies(c);
        }
      } catch {
        clearAuthCookies(c);
      }
      c.get('logger').info('auth.sign_out', {
        requestId: c.get('requestId'),
        status: 200,
      });
      return c.json({ ok: true });
    });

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
    requireAuthSession,
    mount,
    close: async () => {
      const closers: Promise<unknown>[] = [betterAuthPool.end()];
      if (ownsAuthDb) closers.push(authDb.close());
      await Promise.allSettled(closers);
    },
  };
}
