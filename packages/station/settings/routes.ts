import type { Database, TenantSession } from '@flicker/db';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { readJson } from '../src/record-id';
import { confirmActor, getPrincipal } from '../staff/access';
import type { StaffService } from '../staff/service';
import { changeSettings, readAllChosen, withDefaults, type SettingsManifest } from './settings';

const changeBody = z
  .record(z.string().max(63), z.union([z.boolean(), z.string(), z.number(), z.null()]))
  .refine((body) => {
    const { length } = Object.keys(body);
    return length > 0 && length <= 100;
  });

export interface SettingsOptions {
  readonly dataDb: Database;
  readonly staff: Pick<StaffService, 'requireStaff'>;
  readonly manifests: readonly SettingsManifest[];
  /** The docks this restaurant may use, switched on or not. The others stay hidden. */
  readonly approvedDocks: (session: TenantSession) => Promise<ReadonlySet<string>>;
  readonly onChange: (tenantId: string, dockId: string) => void;
}

/** What the settings screen shows for one dock. */
function view(manifest: SettingsManifest, chosen: Readonly<Record<string, unknown>>) {
  const values: Readonly<Record<string, unknown>> = withDefaults(manifest, chosen);
  return {
    dockId: manifest.id,
    name: manifest.name,
    settings: Object.entries(manifest.settings).map(([key, setting]) => ({
      key,
      label: setting.label,
      type: setting.type,
      value: values[key],
      default: setting.default,
    })),
  };
}

/** `GET /api/settings` and `PATCH /api/settings/:dockId`, for owners and managers. */
export function mountSettings(app: Hono<StationEnv>, options: SettingsOptions): void {
  const { dataDb, staff, manifests } = options;

  app.get('/api/settings', staff.requireStaff('docks.manage'), async (c) => {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    const session = { tenantId: principal.tenantId };
    const approved = await options.approvedDocks(session);
    const chosen = await dataDb.withTenant(session, (tx) => readAllChosen(tx, session));
    return c.json({
      docks: manifests
        .filter((m) => approved.has(m.id) && Object.keys(m.settings).length > 0)
        .map((m) => view(m, chosen.get(m.id) ?? {})),
    });
  });

  /** Only the settings named in the body change. `null` goes back to the default. */
  app.patch('/api/settings/:dockId', staff.requireStaff('docks.manage'), async (c) => {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    const session = { tenantId: principal.tenantId };
    const manifest = manifests.find((m) => m.id === c.req.param('dockId'));
    if (manifest === undefined || !(await options.approvedDocks(session)).has(manifest.id)) {
      throw new AppError('NOT_FOUND');
    }
    const body = await readJson(c, changeBody);
    const values = await dataDb.withTenant(session, async (tx) => {
      await confirmActor(tx, principal, 'docks.manage');
      return changeSettings(tx, session, manifest, body);
    });
    options.onChange(session.tenantId, manifest.id);
    return c.json(view(manifest, values));
  });
}
