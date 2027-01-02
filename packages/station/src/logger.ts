import { ERROR_CATALOG, type ErrorCode } from './errors';

export type SafeLogLevel = 'info' | 'warn' | 'error';

export type SafeLogEvent =
  | 'http.request'
  | 'http.error'
  | 'health.db_failed'
  | 'health.screen_fault'
  | 'server.started'
  | 'server.stopped'
  | 'server.error'
  | 'auth.otp_send_requested'
  | 'auth.otp_send_failed'
  | 'auth.signup_limit_reached'
  | 'auth.otp_verify_succeeded'
  | 'auth.otp_verify_failed'
  | 'auth.totp_setup'
  | 'auth.totp_confirm_succeeded'
  | 'auth.totp_confirm_failed'
  | 'auth.totp_verify_succeeded'
  | 'auth.totp_verify_failed'
  | 'auth.totp_locked'
  | 'auth.totp_replay_blocked'
  | 'auth.recovery_code_used'
  | 'auth.recovery_code_failed'
  | 'auth.recovery_codes_renewed'
  | 'auth.recovery_codes_renew_failed'
  | 'auth.tenant_selected'
  | 'auth.sign_out'
  | 'events.delivery_failed'
  | 'docks.tick_failed'
  | 'events.dispatch_failed'
  | 'device.registered'
  | 'device.removed'
  | 'staff.changed'
  | 'staff.signed_in'
  | 'staff.pin_incorrect'
  | 'staff.pin_locked'
  | 'staff.approval_given'
  | 'visits.cleanup_done'
  | 'visits.cleanup_failed'
  | 'dues.look_failed'
  | 'dues.notice_failed'
  | 'pay.look_failed'
  | 'pay.step_failed'
  | 'pay.mail_failed'
  | 'pay.not_counted'
  | 'pay.refund_failed'
  | 'pay.approval_refused'
  | 'pay.message_refused'
  | 'whatsapp.look_failed'
  | 'whatsapp.paused'
  | 'whatsapp.check_failed'
  | 'whatsapp.answer_failed';

export type SafeHttpMethod =
  'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'OTHER';

export interface SafeLogFields {
  readonly requestId?: string;
  readonly method?: SafeHttpMethod;
  readonly route?: string;
  readonly status?: number;
  readonly durationMs?: number;
  readonly errorCode?: ErrorCode;
  readonly pgCode?: string;
  readonly issueCodes?: readonly string[];
  readonly check?: 'control' | 'data';
  readonly port?: number;
  readonly replay?: boolean;
  readonly dockId?: string;
  readonly eventType?: string;
  readonly failures?: number;
  readonly deleted?: number;
  /** A screen's name from a dock's manifest. */
  readonly screen?: string;
}

export interface SafeLogger {
  info(event: SafeLogEvent, fields?: SafeLogFields): void;
  warn(event: SafeLogEvent, fields?: SafeLogFields): void;
  error(event: SafeLogEvent, fields?: SafeLogFields): void;
}

export interface SafeLoggerOptions {
  readonly write?: (line: string) => void;
  readonly now?: () => Date;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PG_CODE_RE = /^[0-9A-Z]{5}$/;
const ISSUE_CODE_RE = /^[a-z_]{1,40}$/;
const DOCK_ID_RE = /^[a-z][a-z0-9-]{0,62}$/;
const EVENT_TYPE_RE = /^[a-z][a-z0-9._-]{0,79}$/;
const SCREEN_RE = /^[a-z][a-z0-9_-]{0,79}$/;
const ROUTE_SEGMENT_RE = /^(\/[a-zA-Z0-9._:-]*)+$/;
const METHODS = new Set<SafeHttpMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);

export function safeMethod(method: string): SafeHttpMethod {
  const upper = method.toUpperCase() as SafeHttpMethod;
  return METHODS.has(upper) ? upper : 'OTHER';
}

function safeRoute(route: string): string {
  if (route === 'unmatched') return 'unmatched';
  const withoutQuery = route.split('?', 1)[0] ?? '';
  if (withoutQuery.startsWith('/') && ROUTE_SEGMENT_RE.test(withoutQuery)) return withoutQuery;
  return 'unmatched';
}

function sanitizeFields(fields: SafeLogFields | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  if (fields.requestId !== undefined && UUID_RE.test(fields.requestId)) {
    out['requestId'] = fields.requestId;
  }
  if (fields.method !== undefined && (METHODS.has(fields.method) || fields.method === 'OTHER')) {
    out['method'] = fields.method;
  }
  if (fields.route !== undefined) {
    out['route'] = safeRoute(fields.route);
  }
  if (
    fields.status !== undefined &&
    Number.isInteger(fields.status) &&
    fields.status >= 100 &&
    fields.status <= 599
  ) {
    out['status'] = fields.status;
  }
  if (
    fields.durationMs !== undefined &&
    Number.isFinite(fields.durationMs) &&
    fields.durationMs >= 0
  ) {
    out['durationMs'] = Math.round(fields.durationMs);
  }
  if (fields.errorCode !== undefined && Object.hasOwn(ERROR_CATALOG, fields.errorCode)) {
    out['errorCode'] = fields.errorCode;
  }
  if (fields.pgCode !== undefined && PG_CODE_RE.test(fields.pgCode)) {
    out['pgCode'] = fields.pgCode;
  }
  if (fields.issueCodes !== undefined) {
    const clean = fields.issueCodes.filter((c) => ISSUE_CODE_RE.test(c));
    if (clean.length > 0) out['issueCodes'] = clean;
  }
  if (fields.check === 'control' || fields.check === 'data') {
    out['check'] = fields.check;
  }
  if (
    fields.port !== undefined &&
    Number.isInteger(fields.port) &&
    fields.port >= 1 &&
    fields.port <= 65535
  ) {
    out['port'] = fields.port;
  }
  if (typeof fields.replay === 'boolean') {
    out['replay'] = fields.replay;
  }
  if (fields.dockId !== undefined && DOCK_ID_RE.test(fields.dockId)) {
    out['dockId'] = fields.dockId;
  }
  if (fields.eventType !== undefined && EVENT_TYPE_RE.test(fields.eventType)) {
    out['eventType'] = fields.eventType;
  }
  if (
    fields.failures !== undefined &&
    Number.isSafeInteger(fields.failures) &&
    fields.failures >= 0
  ) {
    out['failures'] = fields.failures;
  }
  if (fields.deleted !== undefined && Number.isSafeInteger(fields.deleted) && fields.deleted >= 0) {
    out['deleted'] = fields.deleted;
  }
  if (fields.screen !== undefined && SCREEN_RE.test(fields.screen)) {
    out['screen'] = fields.screen;
  }
  return out;
}

/** Structured JSON logger that accepts only allowlisted safe fields (L-039). */
export function createLogger(options: SafeLoggerOptions = {}): SafeLogger {
  const write =
    options.write ??
    ((line: string) => {
      process.stdout.write(`${line}\n`);
    });
  const now = options.now ?? (() => new Date());

  const emit = (level: SafeLogLevel, event: SafeLogEvent, fields?: SafeLogFields) => {
    const entry = {
      ts: now().toISOString(),
      level,
      event,
      ...sanitizeFields(fields),
    };
    write(JSON.stringify(entry));
  };

  return {
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields),
  };
}
