import { control, type Database, type TenantSession } from '@flicker/db';
import { AppError, ERROR_CATALOG, type StationEnv } from '@flicker/station';
import { and, eq, inArray } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import type { DockDefinition, DockOpenItem, DockState } from './manifest';

export const DOCK_STATE_HEADER = 'X-Dock-State';
const READ_METHODS = new Set(['GET', 'HEAD']);

export interface DockSwitchFlags {
  readonly emergencyStopped: boolean;
  readonly approved: boolean;
  readonly enabled: boolean;
  readonly dependenciesReady: boolean;
}

/**
 * Resolves a single dock's effective state in the required order:
 * emergency stop -> approved -> switched on -> needs.
 */
export function resolveDockState(flags: DockSwitchFlags): DockState {
  if (flags.emergencyStopped) return 'stopped';
  if (!flags.approved) return 'unapproved';
  if (!flags.enabled) return 'off';
  if (!flags.dependenciesReady) return 'missing_dependency';
  return 'on';
}

export interface DockControlRow {
  readonly dockId: string;
  readonly emergencyStopped: boolean;
}

export interface TenantDockRow {
  readonly dockId: string;
  readonly approved: boolean;
  readonly enabled: boolean;
}

export interface DockSwitchEntry {
  readonly dockId: string;
  readonly name: string;
  readonly state: DockState;
  readonly emergencyStopped: boolean;
  readonly approved: boolean;
  readonly enabled: boolean;
  readonly missingDocks: readonly string[];
  readonly missingCapabilities: readonly string[];
}

export interface DockSwitchSnapshot {
  readonly docks: readonly DockSwitchEntry[];
  readonly states: Readonly<Record<string, DockState>>;
}

export interface ResolveStatesOptions {
  readonly baseCapabilities?: readonly string[];
}

/**
 * Computes effective switch states for all mounted docks for one restaurant.
 * Dependencies are solved pessimistically to a fixed point so cycles fail closed.
 */
export function resolveAllDockStates(
  docks: readonly DockDefinition[],
  controlRows: readonly DockControlRow[],
  tenantRows: readonly TenantDockRow[],
  options: ResolveStatesOptions = {},
): DockSwitchSnapshot {
  const controlMap = new Map(controlRows.map((r) => [r.dockId, r.emergencyStopped]));
  const tenantMap = new Map(tenantRows.map((r) => [r.dockId, r]));
  const providerByCapability = new Map<string, string>();
  const baseCaps = new Set(options.baseCapabilities ?? []);

  for (const dock of docks) {
    for (const cap of dock.manifest.capabilities.provides) {
      providerByCapability.set(cap, dock.manifest.id);
    }
  }

  const baseStateById = new Map<string, DockState>();
  for (const dock of docks) {
    const id = dock.manifest.id;
    const emergencyStopped = controlMap.get(id) === true;
    const tenant = tenantMap.get(id);
    const approved = tenant?.approved === true;
    const enabled = tenant?.enabled === true;
    baseStateById.set(
      id,
      resolveDockState({ emergencyStopped, approved, enabled, dependenciesReady: true }),
    );
  }

  const ready = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const dock of docks) {
      const id = dock.manifest.id;
      if (ready.has(id) || baseStateById.get(id) !== 'on') continue;
      const docksOk = dock.manifest.requiresDocks.every((req) => ready.has(req));
      const capsOk = dock.manifest.capabilities.requires.every((cap) => {
        if (baseCaps.has(cap)) return true;
        const provider = providerByCapability.get(cap);
        return provider !== undefined && ready.has(provider);
      });
      if (docksOk && capsOk) {
        ready.add(id);
        changed = true;
      }
    }
  }

  const states: Record<string, DockState> = {};
  const entries: DockSwitchEntry[] = docks.map((dock) => {
    const id = dock.manifest.id;
    const emergencyStopped = controlMap.get(id) === true;
    const tenant = tenantMap.get(id);
    const approved = tenant?.approved === true;
    const enabled = tenant?.enabled === true;
    const missingDocks = dock.manifest.requiresDocks.filter((req) => !ready.has(req));
    const missingCapabilities = dock.manifest.capabilities.requires.filter((cap) => {
      if (baseCaps.has(cap)) return false;
      const provider = providerByCapability.get(cap);
      return provider === undefined || !ready.has(provider);
    });
    const dependenciesReady = missingDocks.length === 0 && missingCapabilities.length === 0;
    const state = resolveDockState({ emergencyStopped, approved, enabled, dependenciesReady });
    states[id] = state;
    return {
      dockId: id,
      name: dock.manifest.name,
      state,
      emergencyStopped,
      approved,
      enabled,
      missingDocks,
      missingCapabilities,
    };
  });

  return { docks: entries, states };
}

/** Loads fresh switch state from the control database for one restaurant (never cached). */
export async function loadTenantDockStates(
  controlDb: Database,
  session: TenantSession,
  docks: readonly DockDefinition[],
  options: ResolveStatesOptions = {},
): Promise<DockSwitchSnapshot> {
  if (docks.length === 0) return { docks: [], states: {} };
  const ids = docks.map((d) => d.manifest.id);
  const { controlRows, tenantRows } = await controlDb.withTenant(session, async (tx) => {
    const controls = await tx
      .select({
        dockId: control.dockControls.dockId,
        emergencyStopped: control.dockControls.emergencyStopped,
      })
      .from(control.dockControls)
      .where(inArray(control.dockControls.dockId, ids));
    const tenants = await tx
      .select({
        dockId: control.tenantDocks.dockId,
        approved: control.tenantDocks.approved,
        enabled: control.tenantDocks.enabled,
      })
      .from(control.tenantDocks)
      .where(
        and(
          eq(control.tenantDocks.tenantId, session.tenantId),
          inArray(control.tenantDocks.dockId, ids),
        ),
      );
    return { controlRows: controls, tenantRows: tenants };
  });
  return resolveAllDockStates(docks, controlRows, tenantRows, options);
}

const sessionByContext = new WeakMap<Context<StationEnv>, TenantSession>();
const stateByContext = new WeakMap<Context<StationEnv>, DockState>();

export function getDockSession(c: Context<StationEnv>): TenantSession {
  const session = sessionByContext.get(c);
  if (session === undefined) throw new AppError('UNAUTHORIZED');
  return session;
}

export function getDockState(c: Context<StationEnv>): DockState {
  const state = stateByContext.get(c);
  if (state === undefined) throw new AppError('FORBIDDEN');
  return state;
}

export function setDockStateHeader(c: Context<StationEnv>, state: DockState): void {
  if (c.res.headers.has(DOCK_STATE_HEADER)) return;
  try {
    c.res.headers.set(DOCK_STATE_HEADER, state);
  } catch {
    const headers = new Headers(c.res.headers);
    headers.set(DOCK_STATE_HEADER, state);
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers,
    });
  }
}

export function forbiddenDockResponse(c: Context<StationEnv>, state: DockState): Response {
  const spec = ERROR_CATALOG.FORBIDDEN;
  c.header(DOCK_STATE_HEADER, state);
  return c.json(
    {
      error: {
        code: 'FORBIDDEN',
        message: spec.message,
        requestId: c.get('requestId'),
      },
    },
    spec.status,
  );
}

export interface DockGuardOptions {
  readonly dockId: string;
  readonly docks: readonly DockDefinition[];
  readonly controlDb: Database;
  readonly resolveSession: (c: Context<StationEnv>) => Promise<TenantSession | undefined>;
  readonly baseCapabilities?: readonly string[];
}

/**
 * Checks dock switch state fresh on every request.
 * - unapproved: 403 on all methods.
 * - off / stopped / missing_dependency: GET and HEAD allowed (old records stay readable);
 *   all other methods blocked with 403.
 * - on: all methods allowed.
 */
export function dockGuardMiddleware(options: DockGuardOptions): MiddlewareHandler<StationEnv> {
  const resolveOpts: ResolveStatesOptions =
    options.baseCapabilities !== undefined ? { baseCapabilities: options.baseCapabilities } : {};

  return async (c, next) => {
    const session = await options.resolveSession(c);
    if (session === undefined) {
      throw new AppError('UNAUTHORIZED');
    }
    const snapshot = await loadTenantDockStates(options.controlDb, session, options.docks, {
      ...resolveOpts,
    });
    const state = snapshot.states[options.dockId] ?? 'unapproved';
    sessionByContext.set(c, session);
    stateByContext.set(c, state);
    c.header(DOCK_STATE_HEADER, state);

    if (state === 'unapproved') {
      return forbiddenDockResponse(c, state);
    }
    if (state !== 'on' && !READ_METHODS.has(c.req.method.toUpperCase())) {
      return forbiddenDockResponse(c, state);
    }

    await next();
    setDockStateHeader(c, state);
  };
}

export interface RequestDisableDeps {
  readonly controlDb: Database;
  readonly dataDb: Database;
  readonly docks?: readonly DockDefinition[];
  readonly baseCapabilities?: readonly string[];
}

export interface RequestDisableResult {
  readonly disabled: boolean;
  readonly forbidden?: boolean;
  readonly state: DockState;
  readonly openItems: readonly DockOpenItem[];
  readonly newlyOpenedItems: readonly DockOpenItem[];
  /** The dock failed to list its open items, so the lists here may be incomplete. */
  readonly openItemsUnreadable?: true;
}

/**
 * Checks approval first (returning forbidden without calling openItems when unapproved/missing),
 * lists open items before disabling, and leaves `enabled` unchanged unless confirm is true.
 *
 * Because dataDb and controlDb are separate databases, L-067 forbids holding a transaction on one
 * while querying the other. A new item can therefore open during the window between checking
 * openItems and committing enabled = false. We re-check openItems immediately after disabling and
 * return any newlyOpenedItems so staff are warned right away.
 */
export async function requestDisableDock(
  deps: RequestDisableDeps,
  session: TenantSession,
  dock: DockDefinition,
  options: { readonly confirm?: boolean } = {},
): Promise<RequestDisableResult> {
  const dockId = dock.manifest.id;
  const allDocks = deps.docks ?? [dock];
  const resolveOpts: ResolveStatesOptions =
    deps.baseCapabilities !== undefined ? { baseCapabilities: deps.baseCapabilities } : {};

  const initial = await loadTenantDockStates(deps.controlDb, session, allDocks, resolveOpts);
  const current = initial.docks.find((entry) => entry.dockId === dockId);
  const currentState = current?.state ?? 'unapproved';
  if (current === undefined || !current.approved) {
    return {
      disabled: false,
      forbidden: true,
      state: currentState,
      openItems: [],
      newlyOpenedItems: [],
    };
  }

  const ctx = { session, dataDb: deps.dataDb, controlDb: deps.controlDb };
  let openItems: readonly DockOpenItem[] = [];
  let unreadable = false;
  try {
    openItems = await dock.openItems(ctx);
  } catch {
    // A broken dock must still be possible to turn off, but only knowingly.
    unreadable = true;
  }
  if ((openItems.length > 0 || unreadable) && options.confirm !== true) {
    return {
      disabled: false,
      state: currentState,
      openItems,
      newlyOpenedItems: [],
      ...(unreadable ? { openItemsUnreadable: true } : {}),
    };
  }

  const outcome = await deps.controlDb.withTenant(session, async (tx) => {
    const controls = await tx
      .select({
        dockId: control.dockControls.dockId,
        emergencyStopped: control.dockControls.emergencyStopped,
      })
      .from(control.dockControls)
      .where(eq(control.dockControls.dockId, dockId));
    const [updated] = await tx
      .update(control.tenantDocks)
      .set({ enabled: false, updatedAt: new Date() })
      .where(
        and(
          eq(control.tenantDocks.tenantId, session.tenantId),
          eq(control.tenantDocks.dockId, dockId),
          eq(control.tenantDocks.approved, true),
        ),
      )
      .returning({ dockId: control.tenantDocks.dockId });
    const stopped = controls[0]?.emergencyStopped === true;
    if (updated === undefined) {
      return { ok: false as const, state: (stopped ? 'stopped' : 'unapproved') as DockState };
    }
    return { ok: true as const, state: (stopped ? 'stopped' : 'off') as DockState };
  });

  if (!outcome.ok) {
    return {
      disabled: false,
      forbidden: true,
      state: outcome.state,
      openItems: [],
      newlyOpenedItems: [],
    };
  }

  let newlyOpenedItems: readonly DockOpenItem[];
  try {
    const afterOpenItems = await dock.openItems(ctx);
    const seen = new Set(openItems.map((item) => JSON.stringify([item.kind, item.id])));
    newlyOpenedItems = afterOpenItems.filter(
      (item) => !seen.has(JSON.stringify([item.kind, item.id])),
    );
  } catch {
    // enabled = false has already committed; do not fail the request with 500.
    newlyOpenedItems = [];
    unreadable = true;
  }

  return {
    disabled: true,
    state: outcome.state,
    openItems,
    newlyOpenedItems,
    ...(unreadable ? { openItemsUnreadable: true } : {}),
  };
}
