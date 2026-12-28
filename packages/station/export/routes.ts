import { Readable } from 'node:stream';
import type { Database } from '@flicker/db';
import type { Hono } from 'hono';
import { recordActivity } from '../activity/record';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { getPrincipal } from '../staff/access';
import type { StaffService } from '../staff/service';
import { buildExport } from './build';

export interface ExportOptions {
  readonly databases: { readonly control: Database; readonly data: Database };
  readonly staff: Pick<StaffService, 'requireStaff'>;
}

const RETRY_SECONDS = 30;

/** `POST /api/export`: a zip of everything this restaurant has recorded. Owners only. */
export function mountExport(app: Hono<StationEnv>, { databases, staff }: ExportOptions): void {
  // One at a time for the whole server, which is small and has bills to take meanwhile.
  let busy = false;

  app.post('/api/export', staff.requireStaff(), async (c) => {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    if (principal.role !== 'owner') throw new AppError('FORBIDDEN');
    if (busy) throw new AppError('SERVICE_UNAVAILABLE', { retryAfterSeconds: RETRY_SECONDS });
    busy = true;
    try {
      // Saved first: data must never leave without a trace, even if the download then fails.
      await databases.data.withTenant({ tenantId: principal.tenantId }, (tx) =>
        recordActivity(tx, principal, { action: 'export.started' }),
      );
      const { file, size } = await buildExport(databases, { tenantId: principal.tenantId });
      const day = new Date(Date.now() + 5.5 * 60 * 60_000).toISOString().slice(0, 10);
      return c.body(Readable.toWeb(file.createReadStream({ start: 0 })) as ReadableStream, 200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(size),
        'Content-Disposition': `attachment; filename="flicker-data-${day}.zip"`,
      });
    } finally {
      busy = false;
    }
  });
}
