import type { DockDefinition } from '@flicker/dock-sdk';
import {
  AppError,
  createLogger,
  readJson,
  type SafeLogFields,
  type SafeLogger,
  type StationEnv,
} from '@flicker/station';
import { getPrincipal, type StaffService } from '@flicker/station/staff';
import type { Hono } from 'hono';
import { z } from 'zod';

/** One kind of fault and how often it happened. Codes and names from our own code only. */
export interface Fault {
  readonly event: string;
  readonly errorCode?: string;
  readonly pgCode?: string;
  readonly route?: string;
  readonly dockId?: string;
  readonly eventType?: string;
  readonly screen?: string;
  readonly count: number;
  readonly lastAt: string;
}

export interface HealthReport {
  /** Counting started here: the server's last start. */
  readonly since: string;
  /** False while faults come so often that a person should look. */
  readonly ok: boolean;
  /** The latest first. */
  readonly faults: readonly Fault[];
}

export interface Reporter {
  readonly tenantId: string;
  /** The owner's or staff member's id. */
  readonly personId: string;
}

export interface FaultWatch {
  /** Writes to the given log, and counts the faults on the way. */
  readonly logger: SafeLogger;
  /**
   * A fault that a page reported. Neither one restaurant alone nor one person, whatever number of
   * restaurants they have, can set off the alarm.
   */
  screenFault(from: Reporter, fields: SafeLogFields): void;
  report(): HealthReport;
}

const WINDOW_MS = 10 * 60_000;
const ALARM_AT = 10;
/** How many faults that count towards the alarm may come from one restaurant's or person's pages. */
const PER_REPORTER = 3;
const MAX_KINDS = 200;
const KEPT_FIELDS = [
  'event',
  'errorCode',
  'pgCode',
  'route',
  'dockId',
  'eventType',
  'screen',
] as const;

/**
 * Counts faults in memory. It reads them after the log's own filter, so nothing gets into a report
 * that may not be in the log: no names, numbers, ids or messages.
 */
export function createFaultWatch(log: SafeLogger, now: () => number = Date.now): FaultWatch {
  const since = new Date(now()).toISOString();
  const faults = new Map<string, Fault>();
  let recent: { readonly at: number; readonly from?: Reporter }[] = [];

  function count(line: string): void {
    const entry = JSON.parse(line) as Record<string, unknown>;
    // Refused requests are not faults: a wrong PIN or an old sign-in is the server working.
    if (entry['event'] === 'http.error' && Number(entry['status']) < 500) return;
    const kept = Object.fromEntries(
      KEPT_FIELDS.filter((f) => entry[f] !== undefined).map((f) => [f, String(entry[f])]),
    ) as Pick<Fault, (typeof KEPT_FIELDS)[number]>;
    const key = JSON.stringify(kept);
    const at = now();
    const earlier = faults.get(key);
    // Put last again, so the first one is always the oldest.
    faults.delete(key);
    faults.set(key, {
      ...kept,
      count: (earlier?.count ?? 0) + 1,
      lastAt: new Date(at).toISOString(),
    });
    const [oldest] = faults.keys();
    if (faults.size > MAX_KINDS && oldest !== undefined) faults.delete(oldest);
    if (entry['event'] !== 'health.screen_fault') towardsAlarm();
  }

  function towardsAlarm(from?: Reporter): void {
    const at = now();
    recent = recent.filter((r) => r.at > at - WINDOW_MS);
    if (from !== undefined) {
      const restaurant = recent.filter((r) => r.from?.tenantId === from.tenantId).length;
      const person = recent.filter((r) => r.from?.personId === from.personId).length;
      if (restaurant >= PER_REPORTER || person >= PER_REPORTER) return;
      recent.push({ at, from });
    } else {
      recent.push({ at });
    }
    if (recent.length > ALARM_AT) recent.shift();
  }
  const counter = createLogger({ write: count });

  return {
    logger: {
      info: (event, fields) => log.info(event, fields),
      warn: (event, fields) => log.warn(event, fields),
      error(event, fields) {
        log.error(event, fields);
        counter.error(event, fields);
      },
    },
    screenFault(from, fields) {
      log.error('health.screen_fault', fields);
      counter.error('health.screen_fault', fields);
      towardsAlarm(from);
    },
    report() {
      recent = recent.filter((r) => r.at > now() - WINDOW_MS);
      return { since, ok: recent.length < ALARM_AT, faults: [...faults.values()].reverse() };
    },
  };
}

/** What a page may report. There is no field for text, so nobody's data can come along. */
const screenFault = z.strictObject({
  kind: z.enum(['crash', 'load-failed', 'save-failed', 'storage-full']),
  dockId: z.string().optional(),
  screen: z.string().optional(),
});

export interface HealthOptions {
  readonly watch: FaultWatch;
  readonly staff: Pick<StaffService, 'requireStaff'> | undefined;
  readonly docks: readonly DockDefinition[];
  readonly now?: () => number;
}

export function mountHealthReports(app: Hono<StationEnv>, options: HealthOptions): void {
  const { watch, staff, docks, now = Date.now } = options;

  /** For the outside alarm, beside `/api/health`. It says only whether someone should look. */
  app.get('/api/health/faults', (c) => {
    const { ok } = watch.report();
    return c.json({ ok }, ok ? 200 : 503);
  });

  if (staff === undefined) return;
  /** The same fault on the same device counts once in ten minutes, however often it repeats. */
  const reported = new Map<string, number>();
  app.post('/api/health/screens', staff.requireStaff(undefined, { activity: false }), async (c) => {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    const { kind, dockId, screen } = await readJson(c, screenFault);
    const dock = docks.find((d) => d.manifest.id === dockId);
    // Only names from our own manifests get through.
    if (dockId !== undefined && dock === undefined) throw new AppError('VALIDATION_FAILED');
    if (screen !== undefined && dock?.manifest.screens.includes(screen) !== true) {
      throw new AppError('VALIDATION_FAILED');
    }
    const at = now();
    for (const [key, last] of reported) {
      if (last > at - WINDOW_MS) break;
      reported.delete(key);
    }
    const who = principal.kind === 'staff' ? principal.device.id : principal.userId;
    const personId = principal.kind === 'staff' ? principal.staffId : principal.userId;
    const key = [who, kind, dockId, screen].join(' ');
    if (!reported.has(key)) {
      reported.set(key, at);
      watch.screenFault(
        { tenantId: principal.tenantId, personId },
        {
          requestId: c.get('requestId'),
          eventType: kind,
          ...(dockId !== undefined ? { dockId } : {}),
          ...(screen !== undefined ? { screen } : {}),
        },
      );
    }
    return c.json({ ok: true });
  });
}
