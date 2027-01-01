import { control, type Database, type TenantSession, type Tx } from '@flicker/db';
import { AppError, ERROR_CATALOG, type StationEnv } from '@flicker/station';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { Context, Handler, Hono, MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import {
  isFinishingRoute,
  isOpenPublicPage,
  type DockContext,
  type DockDefinition,
  type DockOpenItem,
  type DockState,
} from './manifest';

export const DOCK_STATE_HEADER = 'X-Dock-State';
const READ_METHODS = new Set(['GET', 'HEAD']);

export interface DockSwitchFlags {
  readonly emergencyStopped: boolean;
  readonly approved: boolean;
  readonly enabled: boolean;
  readonly dependenciesReady: boolean;
  /** Not paid for, or its trial is over. What is open can still be finished. */
  readonly readOnly?: boolean;
}

/**
 * Resolves a single dock's effective state in the required order:
 * emergency stop -> approved -> switched on -> needs -> read-only.
 */
export function resolveDockState(flags: DockSwitchFlags): DockState {
  if (flags.emergencyStopped) return 'stopped';
  if (!flags.approved) return 'unapproved';
  if (!flags.enabled) return 'off';
  if (!flags.dependenciesReady) return 'missing_dependency';
  if (flags.readOnly === true) return 'read_only';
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
  /**
   * Since then it is read-only: its trial ended, it was taken away (T-015), or it is not paid for
   * (T-077). Null or left out while it is not.
   */
  readonly readOnlySince?: Date | null;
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
  /** For each dock that is `read_only`: since when. Records made before that still count. */
  readonly readOnlySince: Readonly<Record<string, Date>>;
}

export interface TenantSwitches extends DockSwitchSnapshot {
  /** Since when our team has turned off ordering in the app, here or everywhere (T-083). */
  readonly orderingStoppedAt: Date | null;
}

export interface ResolveStatesOptions {
  readonly baseCapabilities?: readonly string[];
  /**
   * For an owner who sets up while the request waits: the docks they asked for count as switched on.
   * Pass it only for that owner's own requests.
   */
  readonly preparing?: readonly string[];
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
    baseStateById.set(
      id,
      resolveDockState({
        emergencyStopped,
        approved: tenant?.approved === true,
        enabled: tenant?.enabled === true,
        dependenciesReady: true,
        readOnly: tenant?.readOnlySince != null,
      }),
    );
  }

  /** Every dock in one of these states whose needs are met by docks that are in them too. */
  const solve = (allowed: readonly DockState[]): Set<string> => {
    const met = new Set<string>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const dock of docks) {
        const id = dock.manifest.id;
        const state = baseStateById.get(id);
        if (met.has(id) || state === undefined || !allowed.includes(state)) continue;
        const docksOk = dock.manifest.requiresDocks.every((req) => met.has(req));
        const capsOk = dock.manifest.capabilities.requires.every((cap) => {
          if (baseCaps.has(cap)) return true;
          const provider = providerByCapability.get(cap);
          return provider !== undefined && met.has(provider);
        });
        if (docksOk && capsOk) {
          met.add(id);
          changed = true;
        }
      }
    }
    return met;
  };
  const ready = solve(['on']);
  /** Also those that can finish what is open. A dock that needs one of them is read-only with it. */
  const finishing = solve(['on', 'read_only']);

  /** The first moment at which this dock, or one it needs, took nothing new. */
  const sinceOf = (id: string, seen = new Set<string>()): Date | undefined => {
    if (seen.has(id)) return undefined;
    seen.add(id);
    const dock = docks.find((d) => d.manifest.id === id);
    const needed = [
      ...(dock?.manifest.requiresDocks ?? []),
      ...(dock?.manifest.capabilities.requires ?? []).flatMap((cap) => {
        const provider = baseCaps.has(cap) ? undefined : providerByCapability.get(cap);
        return provider === undefined ? [] : [provider];
      }),
    ];
    const moments = [
      tenantMap.get(id)?.readOnlySince ?? undefined,
      ...needed.map((need) => sinceOf(need, seen)),
    ].filter((at) => at !== undefined);
    return moments.sort((a, b) => a.getTime() - b.getTime())[0];
  };
  const readOnlySince: Record<string, Date> = {};

  const states: Record<string, DockState> = {};
  const entries: DockSwitchEntry[] = docks.map((dock) => {
    const id = dock.manifest.id;
    const emergencyStopped = controlMap.get(id) === true;
    const tenant = tenantMap.get(id);
    const approved = tenant?.approved === true;
    // What the restaurant may use as it likes. A read-only one cannot be switched on again.
    const readOnly = tenant?.readOnlySince != null;
    const enabled = tenant?.enabled === true && !readOnly;
    const missingDocks = dock.manifest.requiresDocks.filter((req) => !ready.has(req));
    const missingCapabilities = dock.manifest.capabilities.requires.filter((cap) => {
      if (baseCaps.has(cap)) return false;
      const provider = providerByCapability.get(cap);
      return provider === undefined || !ready.has(provider);
    });
    const dependenciesReady = missingDocks.length === 0 && missingCapabilities.length === 0;
    const state = resolveDockState({
      emergencyStopped,
      approved,
      enabled: tenant?.enabled === true,
      dependenciesReady: dependenciesReady || finishing.has(id),
      readOnly: readOnly || !dependenciesReady,
    });
    states[id] = state;
    const since = state === 'read_only' ? sinceOf(id) : undefined;
    if (since !== undefined) readOnlySince[id] = since;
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

  return { docks: entries, states, readOnlySince };
}

export interface SwitchRows {
  readonly controlRows: readonly DockControlRow[];
  readonly tenantRows: readonly TenantDockRow[];
}

/**
 * Reads the switches of one restaurant. With `lock`, no other switch of that restaurant can change
 * until this transaction ends. `dock_controls` is never locked: flicker_app may only read it.
 */
export async function readSwitchRows(
  tx: Tx,
  session: TenantSession,
  dockIds: readonly string[],
  options: { readonly lock?: boolean } = {},
): Promise<SwitchRows> {
  const controlRows = await tx
    .select({
      dockId: control.dockControls.dockId,
      emergencyStopped: control.dockControls.emergencyStopped,
    })
    .from(control.dockControls)
    .where(inArray(control.dockControls.dockId, [...dockIds]));
  // The earlier of the two moments that a dock can have. `least` leaves out what is null.
  // Written out, because Drizzle would leave the table's name away and so ask about `d` itself.
  const since = sql`least(tenant_docks.trial_ends_at, (
    SELECT d.read_only_from FROM tenant_dues d
     WHERE d.tenant_id = tenant_docks.tenant_id AND tenant_docks.dock_id = ANY (d.dock_ids)))`;
  // Our team said yes and set a price, but the owner has not agreed to it yet (T-082). Nothing is
  // used before that. A restaurant that agreed once goes on, whatever changes later.
  const agreed = sql<boolean>`(NOT EXISTS (
      SELECT 1 FROM tenant_prices p WHERE p.tenant_id = tenant_docks.tenant_id)
    OR EXISTS (SELECT 1 FROM tenant_agreements a WHERE a.tenant_id = tenant_docks.tenant_id))`;
  const query = tx
    .select({
      dockId: control.tenantDocks.dockId,
      approved: sql<boolean>`tenant_docks.approved AND ${agreed}`,
      enabled: control.tenantDocks.enabled,
      readOnlySince: sql`CASE WHEN ${since} <= now() THEN ${since} END`.mapWith(
        control.tenantDocks.trialEndsAt,
      ) as SQL<Date | null>,
    })
    .from(control.tenantDocks)
    .where(
      and(
        eq(control.tenantDocks.tenantId, session.tenantId),
        inArray(control.tenantDocks.dockId, [...dockIds]),
      ),
    )
    .orderBy(asc(control.tenantDocks.dockId));
  const tenantRows = options.lock === true ? await query.for('update') : await query;
  return { controlRows, tenantRows };
}

/** Since when diners may not order in the app here, by whichever of the two switches came first. */
async function readOrderingStop(tx: Tx, session: TenantSession): Promise<Date | null> {
  const { tenants, orderingControl } = control;
  const [row] = await tx
    .select({ here: tenants.orderingStoppedAt, everywhere: orderingControl.stoppedAt })
    .from(tenants)
    .innerJoin(orderingControl, eq(orderingControl.onlyRow, true))
    .where(eq(tenants.id, session.tenantId));
  // Not found: nothing says that they may.
  if (row === undefined) return new Date(0);
  const { here, everywhere } = row;
  if (here === null || everywhere === null) return here ?? everywhere;
  return here < everywhere ? here : everywhere;
}

/** The same rows, as if this restaurant had just turned one dock on or off. */
export function withSwitch(rows: SwitchRows, dockId: string, enabled: boolean): SwitchRows {
  return {
    controlRows: rows.controlRows,
    tenantRows: rows.tenantRows.map((row) => (row.dockId === dockId ? { ...row, enabled } : row)),
  };
}

/** Loads fresh switch state from the control database for one restaurant (never cached). */
export async function loadTenantDockStates(
  controlDb: Database,
  session: TenantSession,
  docks: readonly DockDefinition[],
  options: ResolveStatesOptions = {},
): Promise<TenantSwitches> {
  if (docks.length === 0) {
    return { docks: [], states: {}, readOnlySince: {}, orderingStoppedAt: null };
  }
  const ids = docks.map((d) => d.manifest.id);
  const { controlRows, tenantRows, orderingStoppedAt } = await controlDb.withTenant(
    session,
    async (tx) => ({
      ...(await readSwitchRows(tx, session, ids)),
      orderingStoppedAt: await readOrderingStop(tx, session),
    }),
  );
  const asked = options.preparing?.map((dockId) => ({ dockId, approved: true, enabled: true }));
  return {
    ...resolveAllDockStates(docks, controlRows, asked ?? tenantRows, options),
    orderingStoppedAt,
  };
}

const sessionByContext = new WeakMap<Context<StationEnv>, TenantSession>();
const stateByContext = new WeakMap<Context<StationEnv>, DockState>();
const statesByContext = new WeakMap<Context<StationEnv>, DockSwitchSnapshot['states']>();
const orderingByContext = new WeakMap<Context<StationEnv>, boolean>();
const readOnlyByContext = new WeakMap<Context<StationEnv>, Date | null>();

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

/** The state of every dock, as the guard read it for this request. */
export function getAllDockStates(c: Context<StationEnv>): DockSwitchSnapshot['states'] {
  const states = statesByContext.get(c);
  if (states === undefined) throw new AppError('FORBIDDEN');
  return states;
}

/** Since when the dock of this request is read-only, as the guard read it. Null while it is not. */
export function getReadOnlySince(c: Context<StationEnv>): Date | null {
  const since = readOnlyByContext.get(c);
  if (since === undefined) throw new AppError('FORBIDDEN');
  return since;
}

/** Whether diners may not order in the app, as the guard read it for this request. */
export function isOrderingStopped(c: Context<StationEnv>): boolean {
  const stopped = orderingByContext.get(c);
  if (stopped === undefined) throw new AppError('FORBIDDEN');
  return stopped;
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
  /** The docks asked for, if this is an owner whose request still waits. */
  readonly preparing?: (c: Context<StationEnv>) => readonly string[] | undefined;
  /** For public pages: a dock that is off shows strangers nothing, not even old records. */
  readonly onlyWhenOn?: boolean;
  /** With `onlyWhenOn`: also while it is read-only, because what is open is still being finished. */
  readonly orReadOnly?: boolean;
  /** Where the dock's own addresses begin, to find the ones that finish something. */
  readonly root?: (c: Context<StationEnv>) => string;
}

type RouteStep = Handler<StationEnv> | MiddlewareHandler<StationEnv>;

const readHandlers = new WeakSet<object>();
const middlewareHandlers = new WeakSet<object>();

/**
 * Marks a POST route that changes nothing, such as a search by name or phone (L-151), so it keeps
 * working when the dock is off: `app.post('/notes/search', asRead(handler))`. Checks for the route
 * go inside too, before the handler. The request never passes on to another route.
 */
export function asRead(...steps: readonly RouteStep[]): MiddlewareHandler<StationEnv> {
  const read: MiddlewareHandler<StationEnv> = async (c) => {
    const run = async (index: number): Promise<Response | undefined> => {
      const step = steps[index];
      if (step === undefined) throw new AppError('NOT_FOUND');
      const answer: unknown = await step(c, async () => {
        const inner = await run(index + 1);
        if (inner !== undefined) c.res = inner;
      });
      return answer instanceof Response ? answer : undefined;
    };
    return (await run(0)) ?? c.res;
  };
  readHandlers.add(read);
  return read;
}

/** Remembers what a dock adds with `use`, because Hono lists `use` and `all` alike. */
export function trackMiddleware(app: Hono<StationEnv>): void {
  const use = app.use.bind(app) as (...args: unknown[]) => unknown;
  app.use = ((...args: unknown[]) => {
    for (const arg of args) if (typeof arg === 'function') middlewareHandlers.add(arg);
    return use(...args);
  }) as typeof app.use;
}

/**
 * True when nothing but middleware and `asRead` routes can run after the guard. Anything else that
 * fits the address, such as `/notes/:id` or an `all` route, makes the request count as a write.
 */
function isMarkedRead(c: Context<StationEnv>): boolean {
  if (c.req.method !== 'POST') return false;
  const routes = matchedRoutes(c)
    .slice(c.req.routeIndex + 1)
    .filter((route) => !middlewareHandlers.has(route.handler));
  return routes.length > 0 && routes.every((route) => readHandlers.has(route.handler));
}

/**
 * Checks dock switch state fresh on every request.
 * - unapproved: 403 on all methods.
 * - off / stopped / missing_dependency: GET, HEAD and routes marked `asRead` allowed (old records
 *   stay readable); everything else blocked with 403.
 * - read_only: the same, and the routes in the dock's `whenReadOnly.finishes`.
 * - on: all methods allowed.
 */
export function dockGuardMiddleware(options: DockGuardOptions): MiddlewareHandler<StationEnv> {
  const resolveOpts: ResolveStatesOptions =
    options.baseCapabilities !== undefined ? { baseCapabilities: options.baseCapabilities } : {};

  const dock = options.docks.find((d) => d.manifest.id === options.dockId);
  const isOneOf = (lists: typeof isFinishingRoute, c: Context<StationEnv>): boolean =>
    dock !== undefined &&
    options.root !== undefined &&
    lists(dock, c.req.method, c.req.path.slice(options.root(c).length) || '/');

  return async (c, next) => {
    const session = await options.resolveSession(c);
    if (session === undefined) {
      throw new AppError('UNAUTHORIZED');
    }
    const preparing = options.preparing?.(c);
    const snapshot = await loadTenantDockStates(options.controlDb, session, options.docks, {
      ...resolveOpts,
      ...(preparing !== undefined ? { preparing } : {}),
    });
    const state = snapshot.states[options.dockId] ?? 'unapproved';
    sessionByContext.set(c, session);
    stateByContext.set(c, state);
    statesByContext.set(c, snapshot.states);
    orderingByContext.set(c, snapshot.orderingStoppedAt !== null);
    readOnlyByContext.set(
      c,
      state === 'read_only' ? (snapshot.readOnlySince[options.dockId] ?? new Date(0)) : null,
    );
    c.header(DOCK_STATE_HEADER, state);

    const works =
      state === 'on' ||
      (state === 'read_only' && (options.orReadOnly === true || isOneOf(isOpenPublicPage, c)));
    if (state === 'unapproved' || (options.onlyWhenOn === true && !works)) {
      return forbiddenDockResponse(c, state);
    }
    if (state === 'read_only' && isOneOf(isFinishingRoute, c)) {
      // Something that was open before.
    } else if (
      state !== 'on' &&
      !READ_METHODS.has(c.req.method.toUpperCase()) &&
      !isMarkedRead(c)
    ) {
      return forbiddenDockResponse(c, state);
    }

    await next();
    setDockStateHeader(c, state);
  };
}

export interface RequestDisableDeps {
  readonly controlDb: Database;
  readonly dataDb: Database;
  /** Every mounted dock, so the ones that need this dock can be named. */
  readonly docks: readonly DockDefinition[];
  readonly baseCapabilities?: readonly string[];
}

export interface AffectedDock {
  readonly dockId: string;
  readonly name: string;
}

export interface RequestDisableResult {
  readonly disabled: boolean;
  readonly forbidden?: boolean;
  readonly state: DockState;
  /** Docks that work now and stop taking new work without this one, directly or through another. */
  readonly affectedDocks: readonly AffectedDock[];
  readonly openItems: readonly DockOpenItem[];
  /** How many are open by the latest count, listed above or not. Null when it could not be read. */
  readonly openItemsTotal: number | null;
  readonly newlyOpenedItems: readonly DockOpenItem[];
  /** The dock failed to list its open items, so the lists here may be incomplete. */
  readonly openItemsUnreadable?: true;
}

/** Docks that are on in `rows` and would not be if `dockId` were off. */
function docksThatNeed(
  dockId: string,
  docks: readonly DockDefinition[],
  rows: SwitchRows,
  options: ResolveStatesOptions,
): AffectedDock[] {
  const without = withSwitch(rows, dockId, false);
  const now = resolveAllDockStates(docks, rows.controlRows, rows.tenantRows, options);
  const then = resolveAllDockStates(docks, without.controlRows, without.tenantRows, options);
  return now.docks
    .filter((d) => d.dockId !== dockId && d.state === 'on' && then.states[d.dockId] !== 'on')
    .map((d) => ({ dockId: d.dockId, name: d.name }));
}

export async function readOpenItems(
  dock: DockDefinition,
  ctx: DockContext,
): Promise<{ items: readonly DockOpenItem[]; total: number } | undefined> {
  try {
    const open = await dock.openItems(ctx);
    if (!('items' in open)) return { items: open, total: open.length };
    // Items can open between a dock's list and its count.
    return { items: open.items, total: Math.max(open.total, open.items.length) };
  } catch {
    // A broken dock must still be possible to turn off, but only knowingly.
    return undefined;
  }
}

/**
 * Checks approval first (returning forbidden without calling openItems when unapproved/missing),
 * then lists open items and the docks that need this one, and leaves `enabled` unchanged if there
 * are any, unless confirm is true.
 *
 * Because dataDb and controlDb are separate databases, L-067 forbids holding a transaction on one
 * while querying the other. A new item can therefore open during the window between checking
 * openItems and committing enabled = false. We re-check openItems immediately after disabling and
 * return any newlyOpenedItems so staff are warned right away. The docks that need this one are
 * checked again under lock, so one turned on in that window is not cut off unannounced.
 */
export async function requestDisableDock(
  deps: RequestDisableDeps,
  session: TenantSession,
  dock: DockDefinition,
  options: { readonly confirm?: boolean } = {},
): Promise<RequestDisableResult> {
  const dockId = dock.manifest.id;
  const { docks } = deps;
  const dockIds = docks.map((d) => d.manifest.id);
  const confirmed = options.confirm === true;
  const resolveOpts: ResolveStatesOptions =
    deps.baseCapabilities !== undefined ? { baseCapabilities: deps.baseCapabilities } : {};
  const stateIn = (rows: SwitchRows): DockSwitchEntry | undefined =>
    resolveAllDockStates(docks, rows.controlRows, rows.tenantRows, resolveOpts).docks.find(
      (entry) => entry.dockId === dockId,
    );
  const forbidden = (state: DockState): RequestDisableResult => ({
    disabled: false,
    forbidden: true,
    state,
    affectedDocks: [],
    openItems: [],
    openItemsTotal: null,
    newlyOpenedItems: [],
  });

  const initial = await deps.controlDb.withTenant(session, (tx) =>
    readSwitchRows(tx, session, dockIds),
  );
  const current = stateIn(initial);
  if (current === undefined || !current.approved) {
    return forbidden(current?.state ?? 'unapproved');
  }

  const ctx = { session, dataDb: deps.dataDb, controlDb: deps.controlDb };
  const before = await readOpenItems(dock, ctx);
  const refused = (
    state: DockState,
    affectedDocks: readonly AffectedDock[],
  ): RequestDisableResult => ({
    disabled: false,
    state,
    affectedDocks,
    openItems: before?.items ?? [],
    openItemsTotal: before?.total ?? null,
    newlyOpenedItems: [],
    ...(before === undefined ? { openItemsUnreadable: true } : {}),
  });

  const affectedBefore = docksThatNeed(dockId, docks, initial, resolveOpts);
  const nothingOpen = before !== undefined && before.total === 0;
  if (!confirmed && (!nothingOpen || affectedBefore.length > 0)) {
    return refused(current.state, affectedBefore);
  }

  const outcome = await deps.controlDb.withTenant(session, async (tx) => {
    const rows = await readSwitchRows(tx, session, dockIds, { lock: true });
    const locked = stateIn(rows);
    if (locked === undefined || !locked.approved) {
      return { kind: 'forbidden' as const, state: locked?.state ?? 'unapproved' };
    }
    const affectedDocks = docksThatNeed(dockId, docks, rows, resolveOpts);
    if (!confirmed && affectedDocks.length > 0) {
      return { kind: 'refused' as const, state: locked.state, affectedDocks };
    }
    await tx
      .update(control.tenantDocks)
      .set({ enabled: false, updatedAt: new Date() })
      .where(
        and(
          eq(control.tenantDocks.tenantId, session.tenantId),
          eq(control.tenantDocks.dockId, dockId),
        ),
      );
    const state: DockState = locked.emergencyStopped ? 'stopped' : 'off';
    return { kind: 'disabled' as const, state, affectedDocks };
  });
  if (outcome.kind === 'forbidden') return forbidden(outcome.state);
  if (outcome.kind === 'refused') return refused(outcome.state, outcome.affectedDocks);

  // enabled = false has already committed; a failure here must not fail the request with 500.
  const after = await readOpenItems(dock, ctx);
  const openItems = before?.items ?? [];
  const seen = new Set(openItems.map((item) => JSON.stringify([item.kind, item.id])));
  const isSeen = (item: DockOpenItem) => seen.has(JSON.stringify([item.kind, item.id]));
  const listed = after?.items ?? [];
  // If the first list was cut off, an unseen item below a seen one is older, not new.
  const cutOff = before !== undefined && before.total > before.items.length;
  const firstSeen = cutOff ? listed.findIndex(isSeen) : -1;
  const newlyOpenedItems = (firstSeen === -1 ? listed : listed.slice(0, firstSeen)).filter(
    (item) => !isSeen(item),
  );
  return {
    disabled: true,
    state: outcome.state,
    affectedDocks: outcome.affectedDocks,
    openItems,
    openItemsTotal: (after ?? before)?.total ?? null,
    newlyOpenedItems,
    ...(before === undefined || after === undefined ? { openItemsUnreadable: true } : {}),
  };
}
