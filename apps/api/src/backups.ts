import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { StationEnv } from '@flicker/station';
import type { Hono } from 'hono';

const MINUTE = 60_000;

/**
 * How old the last good run may be, by the name of its file. The backup service on the server
 * touches the file after a run that worked to the end, the copy to the bucket included. So this
 * also notices a run that never started, which no error message would tell.
 */
const ALLOWED = {
  // Every 6 hours, each with up to 3 tries. Two in a row have failed.
  backup: 13 * 60 * MINUTE,
  // The list of deleted customers, every 5 minutes. Three in a row have failed.
  deleted: 20 * MINUTE,
} as const;
/** A time in the future says that the clock was wrong, not that all is well. */
const CLOCK_SLACK = 5 * MINUTE;

/** Whether both ran lately. Anything but a clear yes counts as no (L-127). */
export async function backupsOnTime(directory: string, now: number): Promise<boolean> {
  const each = await Promise.all(
    Object.entries(ALLOWED).map(async ([name, allowed]) => {
      try {
        const age = now - (await stat(join(directory, name))).mtimeMs;
        return age <= allowed && age >= -CLOCK_SLACK;
      } catch {
        return false;
      }
    }),
  );
  return each.every(Boolean);
}

/**
 * For the outside alarm, beside `/api/health/faults` and apart from it: a backup that fails for
 * days must not hide a new fault. It says only whether someone should look.
 */
export function mountBackupAlarm(
  app: Hono<StationEnv>,
  directory: string,
  now: () => number = Date.now,
): void {
  app.get('/api/health/backups', async (c) => {
    const ok = await backupsOnTime(directory, now());
    return c.json({ ok }, ok ? 200 : 503);
  });
}
