import { control, type Database, type TenantSession } from '@flicker/db';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { newestLegal } from '@flicker/station/legal';
import { getPrincipal } from '@flicker/station/staff';
import { getPublicPlace, getVisit, type DinerService } from '@flicker/station/public';
import { and, eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { createDockCalls, oneTransactionAtATime, type CallerIdentity } from './calls';
import {
  dockManifestSchema,
  isSetupRoute,
  type BusinessDetails,
  type DockDefinition,
  type DockOpenWork,
  type DockRouteDeps,
} from './manifest';
import {
  DOCK_STATE_HEADER,
  dockGuardMiddleware,
  forbiddenDockResponse,
  getAllDockStates,
  getDockSession,
  getDockState,
  getReadOnlySince,
  isOrderingStopped,
  loadTenantDockStates,
  readOpenItems,
  readSwitchRows,
  requestDisableDock,
  resolveAllDockStates,
  trackMiddleware,
  withSwitch,
  type DockGuardOptions,
  type ResolveStatesOptions,
} from './switches';

export interface MountDocksDeps {
  readonly controlDb: Database;
  readonly dataDb: Database;
  /** With `preparing`, also for an owner whose request still waits. Without it they are refused. */
  readonly resolveSession: (
    c: Context<StationEnv>,
    access?: { readonly preparing: boolean; readonly acrossOutlets?: boolean },
  ) => Promise<TenantSession | undefined>;
  /** The restaurant of a locked kitchen screen. Without it, such screens can read nothing. */
  readonly resolveLockedScreen?: (c: Context<StationEnv>) => Promise<TenantSession>;
  /** Any shared device on which nobody has to be signed in. Without it, none can read anything. */
  readonly resolveLockedDevice?: (
    c: Context<StationEnv>,
  ) => Promise<TenantSession & { readonly outletId: string }>;
  readonly baseCapabilities?: readonly string[];
  /** Without it, the public and diner routes of docks are not there at all. */
  readonly diners?: Pick<DinerService, 'openPlace' | 'openVisit'>;
}

const disableBodySchema = z.strictObject({
  confirm: z.boolean().optional(),
});

/** Nothing before the restaurant is approved, or while its owner has not given the details. */
async function readBusiness(
  controlDb: Database,
  session: TenantSession,
): Promise<BusinessDetails | null> {
  return controlDb.withTenant(session, async (tx) => {
    const t = control.tenants;
    const [tenant] = await tx
      .select({ name: t.name })
      .from(t)
      .where(and(eq(t.id, session.tenantId), eq(t.status, 'active')));
    const legal = await newestLegal(tx, session.tenantId);
    return tenant === undefined || legal === null ? null : { name: tenant.name, ...legal };
  });
}

/** The docks asked for, if this is an owner whose request still waits. */
function docksAskedFor(c: Context<StationEnv>): readonly string[] | undefined {
  const principal = getPrincipal(c);
  return principal?.kind === 'owner' ? principal.preparing : undefined;
}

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
 * The routes a dock offers to people without a login, on addresses of their own. A staff route
 * cannot be reached from here by mistake: the dock has to register it a second time.
 */
function mountDinerRoutes(
  app: Hono<StationEnv>,
  dock: DockDefinition,
  dataDb: Database,
  callDockFor: (who: (c: Context<StationEnv>) => CallerIdentity) => DockRouteDeps['callDock'],
  diners: Pick<DinerService, 'openPlace' | 'openVisit'>,
  guardOpts: Omit<DockGuardOptions, 'resolveSession' | 'onlyWhenOn'>,
): void {
  const { id } = dock.manifest;
  if (dock.registerPublicRoutes !== undefined) {
    const publicApp = new Hono<StationEnv>();
    publicApp.use('*', diners.openPlace);
    publicApp.use(
      '*',
      dockGuardMiddleware({
        ...guardOpts,
        onlyWhenOn: true,
        root: (c) => `/api/public/${c.req.param('code') ?? ''}/docks/${id}`,
        resolveSession: async (c) => {
          const { tenantId, outletId } = getPublicPlace(c);
          return { tenantId, outletId };
        },
      }),
    );
    dock.registerPublicRoutes(
      { get: (path, handler) => void publicApp.get(path, handler) },
      {
        dataDb,
        getSession: getDockSession,
        getPlace: getPublicPlace,
        isOrderingStopped,
        isReadOnly: (c) => getDockState(c) === 'read_only',
      },
    );
    app.route(`/api/public/:code/docks/${id}`, publicApp);
  }
  if (dock.registerDinerRoutes !== undefined) {
    const dinerApp = new Hono<StationEnv>();
    dinerApp.use('*', diners.openVisit);
    dinerApp.use(
      '*',
      dockGuardMiddleware({
        ...guardOpts,
        resolveSession: async (c) => {
          const { tenantId, outletId } = getVisit(c);
          return { tenantId, outletId };
        },
        root: (c) => `/api/visits/${c.req.param('visitId') ?? ''}/docks/${id}`,
      }),
    );
    trackMiddleware(dinerApp);
    dock.registerDinerRoutes(dinerApp, {
      dataDb,
      getSession: getDockSession,
      getState: getDockState,
      getVisit,
      isOrderingStopped,
      callDock: callDockFor((c) => ({ kind: 'diner', visit: getVisit(c) })),
    });
    app.route(`/api/visits/:visitId/docks/${id}`, dinerApp);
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
    const session = await deps.resolveSession(c, { preparing: true });
    if (session === undefined) throw new AppError('UNAUTHORIZED');
    const preparing = docksAskedFor(c);
    const snapshot = await loadTenantDockStates(deps.controlDb, session, docks, {
      ...resolveOpts,
      ...(preparing !== undefined ? { preparing } : {}),
    });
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
        affectedDocks: result.affectedDocks,
        openItems: result.openItems,
        openItemsTotal: result.openItemsTotal,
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
      const rows = await readSwitchRows(tx, session, dockIds, { lock: true });
      const snapshot = resolveAllDockStates(docks, rows.controlRows, rows.tenantRows, resolveOpts);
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

      // Collect transitive dock dependencies (requiresDocks + mounted capability providers).
      const providerByCap = new Map<string, string>();
      for (const candidateDock of docks) {
        for (const cap of candidateDock.manifest.capabilities.provides) {
          providerByCap.set(cap, candidateDock.manifest.id);
        }
      }
      const baseCapSet = new Set(deps.baseCapabilities ?? []);
      const needed = new Set<string>();
      const queue = [dockId];
      while (queue.length > 0) {
        const currentId = queue.shift();
        if (currentId === undefined) break;
        const currentDock = dockById.get(currentId);
        if (currentDock === undefined) continue;
        const depIds = [...currentDock.manifest.requiresDocks];
        for (const cap of currentDock.manifest.capabilities.requires) {
          if (baseCapSet.has(cap)) continue;
          const providerId = providerByCap.get(cap);
          if (providerId !== undefined) depIds.push(providerId);
        }
        for (const depId of depIds) {
          if (depId !== dockId && !needed.has(depId)) {
            needed.add(depId);
            queue.push(depId);
          }
        }
      }

      const depIdsToEnable: string[] = [];
      let turnedOn = withSwitch(rows, dockId, true);
      for (const depId of needed) {
        const depEntry = snapshot.docks.find((entry) => entry.dockId === depId);
        if (
          depEntry !== undefined &&
          depEntry.approved &&
          !depEntry.emergencyStopped &&
          !depEntry.enabled
        ) {
          depIdsToEnable.push(depId);
          turnedOn = withSwitch(turnedOn, depId, true);
        }
      }

      // Re-evaluate dependencies as if this dock and its approved, unstopped needs were enabled so unmet needs fail closed.
      const candidate = resolveAllDockStates(
        docks,
        turnedOn.controlRows,
        turnedOn.tenantRows,
        resolveOpts,
      );
      const nextState = candidate.states[dockId] ?? 'missing_dependency';
      if (nextState !== 'on') {
        return { ok: false as const, state: nextState };
      }

      const idsToEnable = [dockId, ...depIdsToEnable].sort();
      for (const idToEnable of idsToEnable) {
        const [updated] = await tx
          .update(control.tenantDocks)
          .set({ enabled: true, updatedAt: new Date() })
          .where(
            and(
              eq(control.tenantDocks.tenantId, session.tenantId),
              eq(control.tenantDocks.dockId, idToEnable),
              eq(control.tenantDocks.approved, true),
            ),
          )
          .returning({ dockId: control.tenantDocks.dockId });
        if (updated === undefined) {
          throw new AppError('FORBIDDEN');
        }
      }
      return { ok: true as const, state: 'on' as const, enabledDocks: depIdsToEnable.sort() };
    });

    if (!outcome.ok) {
      return forbiddenDockResponse(c, outcome.state);
    }
    c.header(DOCK_STATE_HEADER, 'on');
    return c.json({
      enabled: true,
      state: 'on' as const,
      dockId,
      ...(outcome.enabledDocks.length > 0 ? { enabledDocks: outcome.enabledDocks } : {}),
    });
  });

  const calls = createDockCalls(docks);
  const dataDb = oneTransactionAtATime(deps.dataDb);

  for (const dock of docks) {
    const callDockFor =
      (who: (c: Context<StationEnv>) => CallerIdentity): DockRouteDeps['callDock'] =>
      (c, dockId, contract, tx) =>
        calls.from(dock.manifest.id, {
          session: getDockSession(c),
          states: getAllDockStates(c),
          caller: who(c),
          db: dataDb,
          ...(tx !== undefined ? { tx } : {}),
        })(dockId, contract);
    const dockApp = new Hono<StationEnv>();
    const guardOpts = {
      dockId: dock.manifest.id,
      docks,
      controlDb: deps.controlDb,
      ...(deps.baseCapabilities !== undefined ? { baseCapabilities: deps.baseCapabilities } : {}),
    };
    const root = `/api/docks/${dock.manifest.id}`;
    dockApp.use(
      '*',
      dockGuardMiddleware({
        ...guardOpts,
        resolveSession: (c) =>
          deps.resolveSession(c, {
            preparing: isSetupRoute(dock, c.req.method, c.req.path.slice(root.length) || '/'),
            acrossOutlets: dock.acrossOutlets === true,
          }),
        preparing: docksAskedFor,
        root: () => root,
      }),
    );
    trackMiddleware(dockApp);
    dock.registerRoutes(dockApp, {
      dataDb,
      getSession: getDockSession,
      getState: getDockState,
      callDock: callDockFor((c) => {
        const principal = getPrincipal(c);
        if (principal === undefined) throw new AppError('UNAUTHORIZED');
        return { kind: 'staff', principal };
      }),
      readOpenWork: async (c, outletId) => {
        const states = getAllDockStates(c);
        const session = { tenantId: getDockSession(c).tenantId, outletId };
        const open: DockOpenWork[] = [];
        for (const other of docks) {
          const { id, name } = other.manifest;
          if (id === dock.manifest.id || states[id] === 'unapproved') continue;
          const found = await readOpenItems(other, {
            session,
            dataDb: deps.dataDb,
            controlDb: deps.controlDb,
          });
          if (found?.total === 0) continue;
          open.push({ dockId: id, name, items: found?.items ?? [], total: found?.total ?? null });
        }
        return open;
      },
      readBusiness: (c) => readBusiness(deps.controlDb, getDockSession(c)),
      readOnlySince: getReadOnlySince,
    });
    app.route(root, dockApp);
    if (deps.resolveLockedScreen !== undefined && dock.registerLockedRoutes !== undefined) {
      // Addresses of their own, so that no staff route can be reached from a locked screen by mistake.
      const lockedApp = new Hono<StationEnv>();
      lockedApp.use(
        '*',
        dockGuardMiddleware({
          ...guardOpts,
          onlyWhenOn: true,
          orReadOnly: true,
          resolveSession: deps.resolveLockedScreen,
        }),
      );
      dock.registerLockedRoutes(
        { get: (path, handler) => void lockedApp.get(path, handler) },
        { dataDb, getSession: getDockSession },
      );
      app.route(`/api/locked/docks/${dock.manifest.id}`, lockedApp);
    }
    const { resolveLockedDevice } = deps;
    if (resolveLockedDevice !== undefined && dock.registerDeviceRoutes !== undefined) {
      const outlets = new WeakMap<Request, string>();
      const deviceApp = new Hono<StationEnv>();
      deviceApp.use(
        '*',
        dockGuardMiddleware({
          ...guardOpts,
          onlyWhenOn: true,
          orReadOnly: true,
          async resolveSession(c) {
            const { tenantId, outletId } = await resolveLockedDevice(c);
            outlets.set(c.req.raw, outletId);
            return { tenantId, outletId };
          },
        }),
      );
      dock.registerDeviceRoutes(
        { get: (path, handler) => void deviceApp.get(path, handler) },
        {
          dataDb,
          getSession: getDockSession,
          getOutletId(c) {
            const outletId = outlets.get(c.req.raw);
            if (outletId === undefined) throw new AppError('DEVICE_REQUIRED');
            return outletId;
          },
        },
      );
      app.route(`/api/locked/device/${dock.manifest.id}`, deviceApp);
    }
    if (deps.diners !== undefined) {
      mountDinerRoutes(app, dock, dataDb, callDockFor, deps.diners, guardOpts);
    }
  }
}
