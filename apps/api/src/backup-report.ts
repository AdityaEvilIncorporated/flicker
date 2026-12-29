import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError, type StationEnv } from '@flicker/station';
import { getPrincipal, type StaffService } from '@flicker/station/staff';
import type { Hono } from 'hono';

const DAY = 24 * 60 * 60_000;
/** A time in the future says that the clock was wrong, not that all is well. */
const CLOCK_SLACK = 5 * 60_000;
const SHOWN = 5;

export interface BackupReport {
  /** When the last run ended that worked to the end, the copy off the server included. */
  readonly lastGood: string | null;
  /** True when that is more than a day ago, or there is none. */
  readonly old: boolean;
  /** The latest first. */
  readonly runs: readonly { readonly at: string; readonly ok: boolean }[];
}

/**
 * What the server's backup service noted, in the folder the alarm reads too (`backups.ts`). Times
 * and yes or no only: nothing here says how or where backups are made, or whose data is in them.
 * The API can read these files and has no way to the backups themselves or their key.
 */
export async function readBackups(directory: string, now: number): Promise<BackupReport> {
  const inPast = (at: number) => at > 0 && at <= now + CLOCK_SLACK;
  // The time of an empty file, which says 1970 until the first good run.
  const good = await stat(join(directory, 'backup')).then(
    (s) => (inPast(s.mtimeMs) ? s.mtimeMs : null),
    () => null,
  );
  // One line a run, the oldest first: seconds since 1970, then `ok` or `failed`.
  const noted = await readFile(join(directory, 'runs'), 'utf8').catch(() => '');
  const runs = noted
    .split('\n')
    .flatMap((line) => {
      const found = /^(\d{1,11}) (ok|failed)$/.exec(line);
      const at = Number(found?.[1]) * 1000;
      return found && inPast(at) ? [{ at: new Date(at).toISOString(), ok: found[2] === 'ok' }] : [];
    })
    .slice(-SHOWN)
    .reverse();
  return {
    lastGood: good === null ? null : new Date(good).toISOString(),
    old: good === null || now - good > DAY,
    runs,
  };
}

/**
 * `GET /api/backups`, for owners. The same times for every restaurant, because one backup holds all
 * of them, so it tells nobody anything about another. Where there are no backups, such as on a
 * developer's computer, it says that there are none.
 */
export function mountBackupReport(
  app: Hono<StationEnv>,
  {
    staff,
    directory,
    now = Date.now,
  }: {
    readonly staff: Pick<StaffService, 'requireStaff'>;
    readonly directory: string | undefined;
    readonly now?: () => number;
  },
): void {
  app.get('/api/backups', staff.requireStaff(), async (c) => {
    if (getPrincipal(c)?.role !== 'owner') throw new AppError('FORBIDDEN');
    c.header('Cache-Control', 'no-store');
    return c.json(
      directory === undefined
        ? { lastGood: null, old: true, runs: [] }
        : await readBackups(directory, now()),
    );
  });
}
