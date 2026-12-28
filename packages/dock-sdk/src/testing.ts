import { randomUUID } from 'node:crypto';
import type { Database, TenantSession } from '@flicker/db';
import type { Callable, DockCallSet } from '@flicker/schemas';
import { createLogger, createStationApp, type StationEnv } from '@flicker/station';
import type { Hono } from 'hono';
import { answerCalls, type CallAnswerer } from './calls';
import { mountDocks, type MountDocksDeps } from './host';
import { defineDock, type DockDefinition } from './manifest';

const ORIGIN = 'https://app.flicker.example.com';

export interface DockMatrixOptions {
  readonly dock: DockDefinition;
  readonly controlDb: Database;
  readonly dataDb: Database;
  readonly tenantId: string;
  /** Sets the exact switch row for a dock using a test-only superuser connection. */
  readonly setDockControl: (dockId: string, emergencyStopped: boolean) => Promise<void>;
  readonly setTenantDock: (
    tenantId: string,
    dockId: string,
    flags: { approved: boolean; enabled: boolean },
  ) => Promise<void>;
  /** Issues a write request that creates one open record in the dock. */
  readonly probeWrite: (
    app: Hono<StationEnv>,
    origin: string,
    recordId: string,
  ) => Response | Promise<Response>;
  /** Issues a read request that returns records including ones created by probeWrite. */
  readonly probeRead: (app: Hono<StationEnv>) => Response | Promise<Response>;
  /** Issues a POST search whose route is marked `asRead`, if the dock has one. */
  readonly probeSearch?: (
    app: Hono<StationEnv>,
    origin: string,
    recordId: string,
  ) => Response | Promise<Response>;
  /** Verifies that the response body from probeRead still contains the given created record id. */
  readonly readContains: (res: Response, recordId: string) => Promise<boolean>;
  /** False for a dock that never has anything open: it is then turned off without a question. */
  readonly hasOpenItems?: boolean;
  /** Who asks, for a dock that checks roles. Left out: only the restaurant is known. */
  readonly resolveSession?: MountDocksDeps['resolveSession'];
  readonly peerDock?: DockDefinition;
  readonly baseCapabilities?: readonly string[];
}

/**
 * A dock that answers with the pretend one from `@flicker/schemas/testing`, so that your dock can be
 * tested through the real base before the other is built. Its switch is set in the database, as for
 * any dock.
 */
export function standInDock<S extends DockCallSet>(options: {
  readonly id: string;
  readonly number: number;
  readonly contract: S;
  readonly calls: Callable<S>;
}): DockDefinition {
  const { id, number, contract, calls } = options;
  const answers = Object.entries(contract).map(([name, call]) => [
    name,
    {
      ...(call.callers.includes('staff') ? { staff: 'any_role' } : {}),
      answer: (_: unknown, input: never) => calls[name as keyof S](input),
    },
  ]);
  const peer = makePeerDock();
  return defineDock({
    ...peer,
    manifest: {
      ...peer.manifest,
      id,
      number,
      name: `Stand-in ${id}`,
      capabilities: { provides: [], requires: [] },
    },
    offers: answerCalls(contract)(
      Object.fromEntries(answers) as { [K in keyof S]: CallAnswerer<S[K]> },
    ),
  });
}

function makePeerDock(): DockDefinition {
  return defineDock({
    manifest: {
      id: 'matrix-peer',
      number: 9999,
      name: 'Matrix Peer',
      screens: [],
      tables: [],
      capabilities: { provides: ['matrix.peer'], requires: [] },
      requiresDocks: [],
      events: { sends: [], consumes: [] },
      settings: {},
      setupQuestions: [],
      offline: { mode: 'none', qrSupported: false },
      behaviour: { alone: 'Provides a harmless peer route.', whenOff: 'Writes return 403.' },
    },
    registerRoutes(app) {
      app.get('/ping', (c) => c.json({ ok: true }));
      app.post('/ping', (c) => c.json({ ok: true }, 201));
    },
    async openItems() {
      return [];
    },
  });
}

function makeApp(docks: readonly DockDefinition[], options: DockMatrixOptions): Hono<StationEnv> {
  const session: TenantSession = { tenantId: options.tenantId };
  const app = createStationApp({
    allowedOrigins: [ORIGIN],
    logger: createLogger({ write: () => undefined }),
  });
  mountDocks(app, docks, {
    controlDb: options.controlDb,
    dataDb: options.dataDb,
    resolveSession: options.resolveSession ?? (async () => session),
    ...(options.baseCapabilities !== undefined
      ? { baseCapabilities: options.baseCapabilities }
      : {}),
  });
  return app;
}

function controlHeaders(): Record<string, string> {
  return {
    origin: ORIGIN,
    'content-type': 'application/json',
    'x-record-id': randomUUID(),
  };
}

/**
 * Runs the standard dock lifecycle matrix: alone, alongside a peer dock, unapproved,
 * emergency stopped, open-item gate before disabling, switched off (read-only), and re-enabled.
 * Returns a list of problems; an empty array means all checks passed.
 */
export async function runDockMatrix(options: DockMatrixOptions): Promise<string[]> {
  const { dock, tenantId, setDockControl, setTenantDock } = options;
  const id = dock.manifest.id;
  const problems: string[] = [];
  const check = (label: string, ok: boolean, detail?: string) => {
    if (!ok) problems.push(`${id}: ${label}${detail ? ` (${detail})` : ''}`);
  };

  const checkSearch = async (label: string, app: Hono<StationEnv>, expected: number) => {
    if (options.probeSearch === undefined) return;
    const res = await options.probeSearch(app, ORIGIN, randomUUID());
    check(`${label} search is ${expected}`, res.status === expected, `got ${res.status}`);
  };

  // 1. Alone: approved, enabled, not stopped.
  await setDockControl(id, false);
  await setTenantDock(tenantId, id, { approved: true, enabled: true });
  const aloneApp = makeApp([dock], options);
  const firstId = randomUUID();
  const aloneWrite = await options.probeWrite(aloneApp, ORIGIN, firstId);
  check(
    'alone write succeeds',
    aloneWrite.status === 200 || aloneWrite.status === 201,
    `got ${aloneWrite.status}`,
  );
  check('alone write X-Dock-State is on', aloneWrite.headers.get('x-dock-state') === 'on');

  const aloneRead = await options.probeRead(aloneApp);
  check('alone read succeeds', aloneRead.status === 200, `got ${aloneRead.status}`);
  check('alone read contains created record', await options.readContains(aloneRead, firstId));

  await checkSearch('alone', aloneApp, 200);

  // 2. Alongside a peer dock (turning peer off must not affect this dock).
  const peer = options.peerDock ?? makePeerDock();
  await setDockControl(peer.manifest.id, false);
  await setTenantDock(tenantId, peer.manifest.id, { approved: true, enabled: false });
  const peerApp = makeApp([dock, peer], options);
  const secondId = randomUUID();
  const peerWrite = await options.probeWrite(peerApp, ORIGIN, secondId);
  check(
    'with peer off, write succeeds',
    peerWrite.status === 200 || peerWrite.status === 201,
    `got ${peerWrite.status}`,
  );
  const peerRead = await options.probeRead(peerApp);
  check('with peer off, read succeeds', peerRead.status === 200, `got ${peerRead.status}`);

  // 3. Unapproved: read and write both 403, enable refused 403.
  await setTenantDock(tenantId, id, { approved: false, enabled: true });
  const unapprovedRead = await options.probeRead(aloneApp);
  check('unapproved read is 403', unapprovedRead.status === 403, `got ${unapprovedRead.status}`);
  check('unapproved read header', unapprovedRead.headers.get('x-dock-state') === 'unapproved');
  const unapprovedWrite = await options.probeWrite(aloneApp, ORIGIN, randomUUID());
  check('unapproved write is 403', unapprovedWrite.status === 403, `got ${unapprovedWrite.status}`);
  check('unapproved write header', unapprovedWrite.headers.get('x-dock-state') === 'unapproved');
  await checkSearch('unapproved', aloneApp, 403);
  const unapprovedEnable = await aloneApp.request(`/api/docks/${id}/enable`, {
    method: 'POST',
    headers: controlHeaders(),
    body: JSON.stringify({}),
  });
  check(
    'unapproved enable is 403',
    unapprovedEnable.status === 403,
    `got ${unapprovedEnable.status}`,
  );

  // 4. Emergency stopped: write 403, read still 200, enable refused 403.
  await setTenantDock(tenantId, id, { approved: true, enabled: true });
  await setDockControl(id, true);
  const stoppedWrite = await options.probeWrite(aloneApp, ORIGIN, randomUUID());
  check('stopped write is 403', stoppedWrite.status === 403, `got ${stoppedWrite.status}`);
  check('stopped write header', stoppedWrite.headers.get('x-dock-state') === 'stopped');
  const stoppedRead = await options.probeRead(aloneApp);
  check('stopped read is 200', stoppedRead.status === 200, `got ${stoppedRead.status}`);
  check('stopped read header', stoppedRead.headers.get('x-dock-state') === 'stopped');
  check('stopped read keeps old record', await options.readContains(stoppedRead, firstId));
  await checkSearch('stopped', aloneApp, 200);
  const stoppedEnable = await aloneApp.request(`/api/docks/${id}/enable`, {
    method: 'POST',
    headers: controlHeaders(),
    body: JSON.stringify({}),
  });
  check('stopped enable is 403', stoppedEnable.status === 403, `got ${stoppedEnable.status}`);

  // 5. Open items listed before disabling.
  await setDockControl(id, false);
  if (options.hasOpenItems !== false) await checkOpenItems();

  async function checkOpenItems(): Promise<void> {
    const disableNoConfirm = await aloneApp.request(`/api/docks/${id}/disable`, {
      method: 'POST',
      headers: controlHeaders(),
      body: JSON.stringify({}),
    });
    const disableNoConfirmBody = (await disableNoConfirm.json()) as {
      disabled: boolean;
      openItems: readonly unknown[];
      openItemsTotal: number | null;
    };
    check(
      'disable without confirm returns 409',
      disableNoConfirm.status === 409,
      `got ${disableNoConfirm.status}`,
    );
    check('disable without confirm leaves enabled', disableNoConfirmBody.disabled === false);
    check('disable lists open items', disableNoConfirmBody.openItems.length > 0);
    check(
      'disable counts open items',
      (disableNoConfirmBody.openItemsTotal ?? 0) >= disableNoConfirmBody.openItems.length,
    );

    const stillEnabledWrite = await options.probeWrite(aloneApp, ORIGIN, randomUUID());
    check(
      'still writable after unconfirmed disable',
      stillEnabledWrite.status === 200 || stillEnabledWrite.status === 201,
      `got ${stillEnabledWrite.status}`,
    );
  }

  const disableConfirmed = await aloneApp.request(`/api/docks/${id}/disable`, {
    method: 'POST',
    headers: controlHeaders(),
    body: JSON.stringify({ confirm: true }),
  });
  const disableConfirmedBody = (await disableConfirmed.json()) as {
    disabled: boolean;
    openItems: readonly unknown[];
  };
  check(
    'confirmed disable returns 200',
    disableConfirmed.status === 200,
    `got ${disableConfirmed.status}`,
  );
  check('confirmed disable sets disabled=true', disableConfirmedBody.disabled === true);

  // 6. Switched off: writes blocked 403, old records still readable 200.
  const offWrite = await options.probeWrite(aloneApp, ORIGIN, randomUUID());
  check('off write is 403', offWrite.status === 403, `got ${offWrite.status}`);
  check('off write header', offWrite.headers.get('x-dock-state') === 'off');
  const offRead = await options.probeRead(aloneApp);
  check('off read is 200', offRead.status === 200, `got ${offRead.status}`);
  check('off read header', offRead.headers.get('x-dock-state') === 'off');
  check('off read keeps old record', await options.readContains(offRead, firstId));

  await checkSearch('off', aloneApp, 200);

  // 7. Re-enable succeeds when approved and not stopped.
  const reenable = await aloneApp.request(`/api/docks/${id}/enable`, {
    method: 'POST',
    headers: controlHeaders(),
    body: JSON.stringify({}),
  });
  check('re-enable returns 200', reenable.status === 200, `got ${reenable.status}`);
  const afterEnableWrite = await options.probeWrite(aloneApp, ORIGIN, randomUUID());
  check(
    'write succeeds after re-enable',
    afterEnableWrite.status === 200 || afterEnableWrite.status === 201,
    `got ${afterEnableWrite.status}`,
  );

  return problems;
}
