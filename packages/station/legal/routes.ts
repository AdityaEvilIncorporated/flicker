import type { Database } from '@flicker/db';
import type { Context, Hono } from 'hono';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { readJson } from '../src/record-id';
import { confirmActor, getPrincipal, type Principal } from '../staff/access';
import type { StaffService } from '../staff/service';
import { changedFields, legalBody, logLegal, readLegalDetails, saveLegal } from './details';

export interface LegalOptions {
  readonly databases: { readonly control: Database; readonly data: Database };
  readonly staff: Pick<StaffService, 'requireStaff'>;
}

function requireOwner(c: Context<StationEnv>): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  if (principal.role !== 'owner') throw new AppError('FORBIDDEN');
  return principal;
}

/** `GET` and `PUT /api/legal`: the restaurant's own legal details. Owners only. */
export function mountLegal(app: Hono<StationEnv>, { databases, staff }: LegalOptions): void {
  app.get('/api/legal', staff.requireStaff(), async (c) => {
    const { tenantId } = requireOwner(c);
    return c.json({ legal: await readLegalDetails(databases.control, { tenantId }) });
  });

  app.put('/api/legal', staff.requireStaff(), async (c) => {
    const owner = requireOwner(c);
    const session = { tenantId: owner.tenantId };
    const details = await readJson(c, legalBody);
    const id = c.get('recordId');
    if (id === undefined) throw new AppError('RECORD_ID_REQUIRED');

    const fields = changedFields(await readLegalDetails(databases.control, session), details);
    if (fields.length > 0) {
      await databases.data.withTenant(session, async (tx) => {
        if ((await confirmActor(tx, owner, 'docks.manage')) !== 'owner') {
          throw new AppError('FORBIDDEN');
        }
        await logLegal(tx, owner, 'change_asked', id, fields);
      });
      const changed = await databases.control.withTenant(session, (tx) =>
        saveLegal(tx, owner.tenantId, id, details),
      );
      if (changed.length > 0) {
        await databases.data.withTenant(session, (tx) =>
          logLegal(tx, owner, 'changed', id, changed),
        );
      }
    }
    return c.json({ legal: await readLegalDetails(databases.control, session) });
  });
}
