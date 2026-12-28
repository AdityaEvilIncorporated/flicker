import { control, type Database, type TenantSession } from '@flicker/db';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { dockManifestSchema, type DockDefinition } from './manifest';
import {
  DOCK_STATE_HEADER,
  dockGuardMiddleware,
  forbiddenDockResponse,
  getDockSession,
  getDockState,
  loadTenantDockStates,
  requestDisableDock,
  resolveAllDockStates,
  type ResolveStatesOptions,
} from './switches';

export interface MountDocksDeps {
  readonly controlDb: Database;
  readonly dataDb: Database;
  readonly resolveSession: (c: Context<StationEnv>) => Promise<TenantSession | undefined>;
  readonly baseCapabilities?: readonly string[];
}

const disableBodySchema = z.strictObject({
  confirm: z.boolean().optional(),
});

async function readOptionalDisableBody(c: Context<StationEnv>): Promise<{ confirm?: boolean }> {
  const contentType = c.req.header('content-type');
  if (contentType !== undefined && contentType.trim().length > 0) {
    const parsed = await readJson(c, disableBodySchema);
    return parsed.confirm !== undefined ? { confirm: parsed.confirm } : {};
  }
  const raw = c.get('rawBody');
  if (raw !== undefined && raw.byteLength > 0) {
    const parsed = await readJson(c, disableBodySchema);
    return parsed.confirm !== undefined ? { confirm: parsed.confirm } : {};
  }
  return {};
}

function validateDockSet(
  docks: readonly DockDefinition[],
  baseCapabilities: readonly string[],
): void {
  const seenIds = new Set<string>();
  const seenNumbers = new Set<number>();
  const seenCapabilities = new Set<string>(baseCapabilities);

  for (const dock of docks) {
    const manifest = dockManifestSchema.parse(dock.manifest);
    if (seenIds.has(manifest.id)) {
      throw new Error(`Duplicate dock id: ${manifest.id}`);
    }
    if (seenNumbers.has(manifest.number)) {
      throw new Error(`Duplicate dock number: ${manifest.number}`);
    }
    seenIds.add(manifest.id);
    seenNumbers.add(manifest.number);
    for (const cap of manifest.capabilities.provides) {
      if (seenCapabilities.has(cap)) {
        throw new Error(`Duplicate provided capability: ${cap}`);
      }
      seenCapabilities.add(cap);
    }
  }
}

/**
 * Mounts switch endpoints and each dock behind a per-request switch guard.
 * Refuses duplicate dock ids, duplicate dock numbers, or duplicate provided capabilities.
 */
export function mountDocks(
  app: Hono<StationEnv>,
  docks: readonly DockDefinition[],
  deps: MountDocksDeps,
): void {
  const baseCaps = deps.baseCapabilities ?? [];
  validateDockSet(docks, baseCaps);

  const dockById = new Map(docks.map((d) => [d.manifest.id, d]));
  const dockIds = docks.map((d) => d.manifest.id);
  const resolveOpts: ResolveStatesOptions =
    deps.baseCapabilities !== undefined ? { baseCapabilities: deps.baseCapabilities } : {};

  app.get('/api/docks/switches', async (c) => {
    const session = await deps.resolveSession(c);
    if (session === undefined) throw new AppError('UNAUTHORIZED');
    const snapshot = await loadTenantDockStates(deps.controlDb, session, docks, resolveOpts);
    return c.json(snapshot);
  });

  app.post('/api/docks/:dockId/disable', async (c) => {
    const session = await deps.resolveSession(c);
    if (session === undefined) throw new AppError('UNAUTHORIZED');
    const dock = dockById.get(c.req.param('dockId'));
    if (dock === undefined) throw new AppError('NOT_FOUND');
    const body = await readOptionalDisableBody(c);
    const result = await requestDisableDock(
      {
        controlDb: deps.controlDb,
        dataDb: deps.dataDb,
        docks,
        ...(deps.baseCapabilities !== undefined ? { baseCapabilities: deps.baseCapabilities } : {}),
      },
      session,
      dock,
      body.confirm !== undefined ? { confirm: body.confirm } : {},
    );
    if (result.forbidden) {
      return forbiddenDockResponse(c, result.state);
    }
    c.header(DOCK_STATE_HEADER, result.state);
    return c.json(
      {
        disabled: result.disabled,
        openItems: result.openItems,
        newlyOpenedItems: result.newlyOpenedItems,
        ...(result.openItemsUnreadable ? { openItemsUnreadable: true } : {}),
      },
      result.disabled ? 200 : 409,
    );
  });

  app.post('/api/docks/:dockId/enable', async (c) => {
    const session = await deps.resolveSession(c);
    if (session === undefined) throw new AppError('UNAUTHORIZED');
    const dockId = c.req.param('dockId');
    const dock = dockById.get(dockId);
    if (dock === undefined) throw new AppError('NOT_FOUND');

    const outcome = await deps.controlDb.withTenant(session, async (tx) => {
      // Read dock_controls without FOR SHARE (flicker_app has SELECT only); lock only tenant rows.
      const controlRows = await tx
        .select({
          dockId: control.dockControls.dockId,
          emergencyStopped: control.dockControls.emergencyStopped,
        })
        .from(control.dockControls)
        .where(inArray(control.dockControls.dockId, dockIds));
      const tenantRows = await tx
        .select({
          dockId: control.tenantDocks.dockId,
          approved: control.tenantDocks.approved,
          enabled: control.tenantDocks.enabled,
        })
        .from(control.tenantDocks)
        .where(
          and(
            eq(control.tenantDocks.tenantId, session.tenantId),
            inArray(control.tenantDocks.dockId, dockIds),
          ),
        )
        .orderBy(asc(control.tenantDocks.dockId))
        .for('update');

      const snapshot = resolveAllDockStates(docks, controlRows, tenantRows, resolveOpts);
      const current = snapshot.docks.find((entry) => entry.dockId === dockId);
      if (current === undefined) {
        return { ok: false as const, state: 'unapproved' as const };
      }
      if (current.emergencyStopped) {
        return { ok: false as const, state: 'stopped' as const };
      }
      if (!current.approved) {
        return { ok: false as const, state: 'unapproved' as const };
      }

      // Re-evaluate dependencies as if this dock were enabled so unmet needs fail closed.
      const candidate = resolveAllDockStates(
        docks,
        controlRows,
        tenantRows.map((entry) => (entry.dockId === dockId ? { ...entry, enabled: true } : entry)),
        resolveOpts,
      );
      const nextState = candidate.states[dockId] ?? 'missing_dependency';
      if (nextState !== 'on') {
        return { ok: false as const, state: nextState };
      }

      const [updated] = await tx
        .update(control.tenantDocks)
        .set({ enabled: true, updatedAt: new Date() })
        .where(
          and(
            eq(control.tenantDocks.tenantId, session.tenantId),
            eq(control.tenantDocks.dockId, dockId),
            eq(control.tenantDocks.approved, true),
          ),
        )
        .returning({ dockId: control.tenantDocks.dockId });
      if (updated === undefined) {
        return { ok: false as const, state: 'unapproved' as const };
      }
      return { ok: true as const, state: 'on' as const };
    });

    if (!outcome.ok) {
      return forbiddenDockResponse(c, outcome.state);
    }
    c.header(DOCK_STATE_HEADER, 'on');
    return c.json({ enabled: true, state: 'on' as const, dockId });
  });

  for (const dock of docks) {
    const dockApp = new Hono<StationEnv>();
    const guardOpts = {
      dockId: dock.manifest.id,
      docks,
      controlDb: deps.controlDb,
      resolveSession: deps.resolveSession,
      ...(deps.baseCapabilities !== undefined ? { baseCapabilities: deps.baseCapabilities } : {}),
    };
    dockApp.use('*', dockGuardMiddleware(guardOpts));
    dock.registerRoutes(dockApp, {
      dataDb: deps.dataDb,
      getSession: getDockSession,
      getState: getDockState,
    });
    app.route(`/api/docks/${dock.manifest.id}`, dockApp);
  }
}
