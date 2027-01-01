import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError } from 'zod';

export interface ErrorSpec {
  readonly status: ContentfulStatusCode;
  readonly message: string;
}

/** Closed catalog of public error responses. User input never enters these messages. */
export const ERROR_CATALOG = {
  BAD_REQUEST: { status: 400, message: 'Bad request' },
  INVALID_JSON: { status: 400, message: 'Invalid JSON body' },
  VALIDATION_FAILED: { status: 400, message: 'Invalid request data' },
  RECORD_ID_REQUIRED: { status: 400, message: 'Record id is required' },
  INVALID_RECORD_ID: { status: 400, message: 'Invalid record id' },
  RECORD_ID_MISMATCH: { status: 400, message: 'Record id does not match body' },
  UNAUTHORIZED: { status: 401, message: 'Sign-in required' },
  DEVICE_REQUIRED: { status: 401, message: 'This device is not set up' },
  DEVICE_REMOVED: { status: 401, message: 'This device was removed' },
  DEVICE_CODE_ENDED: { status: 409, message: 'This code no longer works. Ask for a new one' },
  PIN_REQUIRED: { status: 401, message: 'Enter your PIN' },
  PIN_INCORRECT: { status: 401, message: 'Wrong PIN' },
  PIN_LOCKED: { status: 429, message: 'Too many wrong PINs' },
  PIN_TOO_EASY: { status: 400, message: 'Choose a PIN that is harder to guess' },
  OWNER_PIN_REQUIRED: { status: 409, message: 'Set an owner PIN first' },
  LAST_OWNER: { status: 409, message: 'The last owner cannot be removed' },
  LAST_SUPERADMIN: { status: 409, message: 'The last superadmin cannot be removed' },
  CHANGED_MEANWHILE: { status: 409, message: 'Someone else changed this in the meantime' },
  OTHER_RESTAURANT: {
    status: 409,
    message:
      'Nothing was saved: another window has opened a different restaurant. Open this one again there, then save here',
  },
  STAFF_FULL: { status: 409, message: 'There is no room for more people. Ask us for help' },
  SETUP_FULL: {
    status: 409,
    message: 'Too many changes for now. You can go on once your restaurant is approved',
  },
  REFERENCE_USED: { status: 409, message: 'This UPI reference is already recorded' },
  OPEN_WORK: { status: 409, message: 'This feature has unfinished work' },
  OPEN_WORK_UNREADABLE: {
    status: 503,
    message: 'Unfinished work could not be read, so nothing was removed',
  },
  PAYMENT_PENDING: { status: 409, message: 'A payment is being checked' },
  PAYMENTS_UNAVAILABLE: { status: 503, message: 'Online payment is not available' },
  SETUP_PAID: { status: 409, message: 'This setup cost is already paid' },
  PRICE_NOT_ALLOWED: { status: 403, message: 'This price is outside your limit' },
  TRIAL_NOT_ALLOWED: { status: 403, message: 'This trial is outside your limit' },
  APPROVAL_REQUIRED: { status: 403, message: 'A manager must approve this' },
  VISIT_ENDED: { status: 401, message: 'This visit has ended. Scan the code again' },
  FORBIDDEN: { status: 403, message: 'Action not allowed' },
  INVALID_ORIGIN: { status: 403, message: 'Request origin is not allowed' },
  NOT_FOUND: { status: 404, message: 'Not found' },
  METHOD_NOT_ALLOWED: { status: 405, message: 'Method not allowed' },
  CONFLICT: { status: 409, message: 'Record already exists' },
  REFERENCE_INVALID: { status: 409, message: 'Referenced record not found' },
  PAYLOAD_TOO_LARGE: { status: 413, message: 'Request body is too large' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, message: 'Unsupported media type' },
  RATE_LIMITED: { status: 429, message: 'Too many requests' },
  DATABASE_ERROR: { status: 500, message: 'Internal server error' },
  INTERNAL_ERROR: { status: 500, message: 'Internal server error' },
  SERVICE_UNAVAILABLE: { status: 503, message: 'Service temporarily unavailable' },
} as const satisfies Record<string, ErrorSpec>;

export type ErrorCode = keyof typeof ERROR_CATALOG;

export interface AppErrorOptions {
  readonly cause?: unknown;
  readonly retryAfterSeconds?: number;
}

/** Safe application error whose message always comes from ERROR_CATALOG. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly retryAfterSeconds?: number;

  constructor(code: ErrorCode, options: AppErrorOptions = {}) {
    super(
      ERROR_CATALOG[code].message,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = 'AppError';
    this.code = code;
    if (options.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = options.retryAfterSeconds;
    }
  }
}

export interface ClassifiedError {
  readonly code: ErrorCode;
  readonly status: ContentfulStatusCode;
  readonly message: string;
  readonly pgCode?: string;
  readonly issueCodes?: readonly string[];
  readonly retryAfterSeconds?: number;
}

// Real PostgreSQL SQLSTATE classes (avoids matching 5-char Node.js errno codes like EPIPE/EPERM).
const PG_SQLSTATE_RE =
  /^(?:0[0-9ABDEFKLMPZ]|2[0-9BF]|3[489BD]|4[024]|5[34578]|F0|HV|P0|XX)[0-9A-Z]{3}$/;
const ISSUE_CODE_RE = /^[a-z_]{1,40}$/;

/** Walks an error and its cause chain (Drizzle wraps pg errors in cause) for a SQLSTATE code. */
export function extractPgCode(err: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth++) {
    if (seen.has(current)) return undefined;
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && PG_SQLSTATE_RE.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** What `pg` says when no connection came free, or none could be opened, in time. */
const NO_CONNECTION = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
]);
/** How long a page waits before it asks again. */
export const BUSY_SECONDS = 2;

/** Too much arrived at once, and nothing of this step was saved. `pg` gives this error no code, so its fixed words are compared. */
function isBusy(err: unknown): boolean {
  let current = err;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    if (NO_CONNECTION.has(current.message)) return true;
    current = current.cause;
  }
  return false;
}

function fromPgCode(pgCode: string): ErrorCode {
  if (pgCode === '23505') return 'CONFLICT';
  if (pgCode === '23503') return 'REFERENCE_INVALID';
  if (
    pgCode === '23514' ||
    pgCode === '23502' ||
    pgCode === '22P02' ||
    pgCode === '22001' ||
    pgCode === '22003'
  ) {
    return 'VALIDATION_FAILED';
  }
  if (pgCode === '42501') return 'FORBIDDEN';
  // Two requests waited for each other and Postgres stopped this one. Nothing of it was saved.
  if (pgCode === '40P01' || pgCode === '40001') return 'SERVICE_UNAVAILABLE';
  if (pgCode === '57P01' || pgCode === '57P03' || pgCode.startsWith('08')) {
    return 'SERVICE_UNAVAILABLE';
  }
  return 'DATABASE_ERROR';
}

function fromHttpStatus(status: number): ErrorCode {
  switch (status) {
    case 400:
      return 'BAD_REQUEST';
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 405:
      return 'METHOD_NOT_ALLOWED';
    case 409:
      return 'CONFLICT';
    case 413:
      return 'PAYLOAD_TOO_LARGE';
    case 415:
      return 'UNSUPPORTED_MEDIA_TYPE';
    case 429:
      return 'RATE_LIMITED';
    case 503:
      return 'SERVICE_UNAVAILABLE';
    default:
      return 'INTERNAL_ERROR';
  }
}

function safeIssueCodes(err: ZodError): readonly string[] {
  const codes = new Set<string>();
  for (const issue of err.issues) {
    if (typeof issue.code === 'string' && ISSUE_CODE_RE.test(issue.code)) {
      codes.add(issue.code);
    }
  }
  return [...codes];
}

/**
 * Maps any thrown value into a static catalog entry and safe metadata for logging.
 * Never passes on err.message (`isBusy` compares it with fixed words), nor reads err.stack, err.detail, err.hint, or Zod paths/keys/messages.
 */
export function classifyError(err: unknown): ClassifiedError {
  if (err instanceof AppError) {
    const spec = ERROR_CATALOG[err.code];
    const result: {
      code: ErrorCode;
      status: ContentfulStatusCode;
      message: string;
      retryAfterSeconds?: number;
    } = { code: err.code, status: spec.status, message: spec.message };
    if (err.retryAfterSeconds !== undefined) {
      result.retryAfterSeconds = err.retryAfterSeconds;
    }
    return result;
  }

  if (err instanceof ZodError) {
    const spec = ERROR_CATALOG.VALIDATION_FAILED;
    const issueCodes = safeIssueCodes(err);
    return issueCodes.length > 0
      ? { code: 'VALIDATION_FAILED', status: spec.status, message: spec.message, issueCodes }
      : { code: 'VALIDATION_FAILED', status: spec.status, message: spec.message };
  }

  const pgCode = extractPgCode(err);
  // 53300: Postgres itself has no room for one more connection.
  if (pgCode === '53300' || isBusy(err)) {
    const { status, message } = ERROR_CATALOG.SERVICE_UNAVAILABLE;
    return {
      ...{ code: 'SERVICE_UNAVAILABLE', status, message, retryAfterSeconds: BUSY_SECONDS },
      ...(pgCode === undefined ? {} : { pgCode }),
    };
  }
  if (pgCode !== undefined) {
    const code = fromPgCode(pgCode);
    const spec = ERROR_CATALOG[code];
    return { code, status: spec.status, message: spec.message, pgCode };
  }

  if (err instanceof HTTPException) {
    const code = fromHttpStatus(err.status);
    const spec = ERROR_CATALOG[code];
    return { code, status: spec.status, message: spec.message };
  }

  const spec = ERROR_CATALOG.INTERNAL_ERROR;
  return { code: 'INTERNAL_ERROR', status: spec.status, message: spec.message };
}
