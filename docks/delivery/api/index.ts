import {
  asRead,
  defineDock,
  pageInput,
  type DockDefinition,
  type DockRouteDeps,
} from '@flicker/dock-sdk';
import { MAX_FILE_BYTES, MenuFileError, readMenuFile } from '@flicker/menu-import';
import { recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { searchCustomers } from '@flicker/station/customers';
import { tellScreens } from '@flicker/station/live';
import { getPrincipal, requirePermission, type Principal } from '@flicker/station/staff';
import type { Context, Hono } from 'hono';
import { deliveryManifest } from '../manifest';
import { handIn, readCash } from './cash';
import {
  addDelivery,
  appsOf,
  cancelDelivery,
  changeDelivery,
  endRun,
  lastAddress,
  packDelivery,
  reopenDelivery,
  ridersOf,
  sendDelivery,
  tickLine,
} from './deliveries';
import {
  deliveryChange,
  deliveryInput,
  endBody,
  handoverInput,
  PAYOUT_BYTES,
  payoutInput,
  phoneInput,
  stepInput,
  tickInput,
} from './input';
import { addPayout, listPayouts, readPayout, removePayout } from './payouts';
import { Refused, type PersonAct, type Place } from './store';
import { openDeliveries, readDelivery, readLog, readOpen, readRuns } from './views';

export { createDeliveryConsumer, deliveryConsumer } from './from-orders';
export { deliverySyncKinds } from './offline';

type Ctx = Context<StationEnv>;

function param(c: Ctx, name: string): string {
  const parsed = recordId.safeParse(c.req.param(name));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data.toLowerCase();
}
function principalOf(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}
function changeIdOf(c: Ctx): string {
  const id = c.get('recordId');
  if (id === undefined) throw new AppError('RECORD_ID_REQUIRED');
  return id.toLowerCase();
}

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  // Who packs sees no customer and no money, and a rider only their own runs.
  const mayPack = requirePermission('deliveries.pack');
  const mayCarry = requirePermission('deliveries.carry');
  const mayManage = requirePermission('deliveries.manage');
  const maySeeReports = requirePermission('reports.view');

  /** One change in one transaction. What was refused is answered with the reason. */
  async function change(c: Ctx, work: (act: PersonAct) => Promise<object>): Promise<Response> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const changeId = changeIdOf(c);
    try {
      const answer = await deps.dataDb.withTenant(session, (tx) =>
        work({
          ...{ tx, session, principal, changeId, at: now(), offline: false },
          staffId: principal.kind === 'staff' ? principal.staffId : null,
          deviceId: principal.kind === 'staff' ? principal.device.id : null,
          log: (activity) => recordActivity(tx, principal, activity),
        }),
      );
      tellScreens(session, deliveryManifest, changeId);
      return c.json(answer);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }
  const read = async (
    c: Ctx,
    work: (place: Place) => Promise<object | undefined>,
  ): Promise<Response> => {
    const session = deps.getSession(c);
    const found = await deps.dataDb.withTenant(session, (tx) => work({ tx, session }));
    if (found === undefined) throw new AppError('NOT_FOUND');
    return c.json(found);
  };

  app.get('/open', mayPack, (c) => read(c, (place) => readOpen(place, principalOf(c), now())));
  app.get('/deliveries', mayManage, (c) => {
    const page = pageInput.safeParse(c.req.query());
    if (!page.success) throw new AppError('VALIDATION_FAILED');
    return read(c, (place) => readLog(place, principalOf(c), page.data));
  });
  app.get('/deliveries/:id', mayPack, (c) => {
    const id = param(c, 'id');
    return read(c, (place) => readDelivery(place, principalOf(c), id));
  });
  app.get('/choices', mayManage, (c) =>
    read(c, async (place) => ({
      apps: await appsOf(place),
      riders: (await ridersOf(place)).map(({ id, name }) => ({ id, name })),
    })),
  );
  /** Somebody calls again: who they are and where the last one went. */
  app.post(
    '/known',
    asRead(mayManage, async (c) => {
      const { phone } = await readJson(c, phoneInput);
      return read(c, async (place) => {
        const { customers } = await searchCustomers(place.tx, place.session.tenantId, {
          ...{ text: phone, limit: 1 },
        });
        const [known] = customers;
        if (known === undefined) return { known: null };
        const address = await lastAddress(place, known.id);
        return { known: { name: known.name, address } };
      });
    }),
  );

  app.post('/deliveries', mayManage, async (c) => {
    const input = await readJson(c, deliveryInput);
    return change(c, (act) => addDelivery(act, input));
  });
  app.post('/deliveries/:id', mayManage, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, deliveryChange);
    return change(c, (act) => changeDelivery(act, id, input));
  });
  app.post('/lines/:id/tick', mayPack, async (c) => {
    const id = param(c, 'id');
    const { packed } = await readJson(c, tickInput);
    return change(c, (act) => tickLine(act, id, packed));
  });
  app.post('/deliveries/:id/packed', mayPack, (c) => {
    const id = param(c, 'id');
    return change(c, (act) => packDelivery(act, id));
  });
  app.post('/deliveries/:id/steps', mayManage, async (c) => {
    const id = param(c, 'id');
    const body = await readJson(c, stepInput);
    return change(c, (act) => {
      switch (body.step) {
        case 'sent':
          return sendDelivery(act, id, body.riderStaffId);
        case 'cancelled':
          return cancelDelivery(act, id, body.reason);
        case 'reopened':
          return reopenDelivery(act, id);
        default:
          return endRun(act, { ...body, deliveryId: id });
      }
    });
  });

  app.get('/runs', mayCarry, (c) => read(c, (place) => readRuns(place, principalOf(c), now())));
  app.post('/runs/end', mayCarry, async (c) => {
    const body = await readJson(c, endBody);
    return change(c, (act) => {
      // An owner signed in by email carries nothing.
      if (act.staffId === null) throw new AppError('FORBIDDEN');
      return endRun(act, body, act.staffId);
    });
  });

  app.get('/cash', mayManage, (c) => read(c, readCash));
  app.post('/handovers', mayManage, async (c) => {
    const input = await readJson(c, handoverInput);
    // A cashier who also rides hands in to somebody else. A manager may be alone in the house.
    const alone = ['owner', 'manager'].includes(principalOf(c).role);
    return change(c, (act) => handIn(act, input, alone));
  });

  app.get('/payouts', maySeeReports, (c) => read(c, listPayouts));
  app.get('/payouts/:id', maySeeReports, (c) => {
    const id = param(c, 'id');
    return read(c, (place) => readPayout(place, id));
  });
  app.post('/payouts', maySeeReports, async (c) => {
    const input = await readJson(c, payoutInput, PAYOUT_BYTES);
    return change(c, (act) => addPayout(act, input));
  });
  app.post('/payouts/:id/remove', maySeeReports, (c) => {
    const id = param(c, 'id');
    return change(c, (act) => removePayout(act, id));
  });
  /** Turns the app's file into rows of text. It saves nothing and keeps nothing. */
  app.post(
    '/file/read',
    asRead(maySeeReports, async (c) => {
      const sent = c.get('rawBody') ?? new Uint8Array(await c.req.arrayBuffer());
      if (sent.byteLength > MAX_FILE_BYTES) throw new AppError('PAYLOAD_TOO_LARGE');
      try {
        return c.json({ rows: readMenuFile(Buffer.from(sent)) });
      } catch (err) {
        if (!(err instanceof MenuFileError)) throw err;
        return c.json({ refusal: { reason: 'bad_file', message: err.message } }, 409);
      }
    }),
  );
}

/** Tests give their own clock. */
export function createDeliveryDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): DockDefinition {
  return defineDock({
    manifest: deliveryManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    largerBodies: [
      { path: '/payouts', maxBytes: PAYOUT_BYTES },
      { path: '/file/read', maxBytes: MAX_FILE_BYTES },
    ],
    // What was taken goes out, comes to its end, and the cash comes in.
    whenReadOnly: {
      finishes: [
        'POST /lines/:id/tick',
        'POST /deliveries/:id/packed',
        'POST /deliveries/:id/steps',
        'POST /runs/end',
        'POST /handovers',
      ],
    },
    async openItems({ dataDb, session }) {
      const { rows, total } = await dataDb.withTenant(session, (tx) =>
        openDeliveries({ tx, session }),
      );
      return {
        items: rows.map((one) => ({
          ...{ kind: 'delivery', id: one.id },
          label: one.appNumber ?? one.orderLabel ?? 'Delivery',
        })),
        total,
      };
    },
  });
}

export const deliveryDock = createDeliveryDock();
