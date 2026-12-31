import { randomUUID } from 'node:crypto';
import {
  answerCalls,
  defineDock,
  pageInput,
  type DockDefinition,
  type DockRouteDeps,
} from '@flicker/dock-sdk';
import type { AnswerContext, DockSetupStep } from '@flicker/dock-sdk';
import { kitchenCalls, menuCalls, ordersCalls, printingCalls } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { tellScreens } from '@flicker/station/live';
import {
  can,
  getPrincipal,
  requirePermission,
  type Permission,
  type Principal,
} from '@flicker/station/staff';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import * as t from '../db/schema';
import { kitchenManifest } from '../manifest';
import {
  cancelInput,
  courseInput,
  id,
  MAX_EXTRA_MINUTES,
  MAX_STATIONS,
  MOST_STATIONS_KEPT,
  moreTimeInput,
  moveInput,
  newStationInput,
  problemInput,
  routingInput,
  slipsInput,
  soldOutInput,
  stationInput,
  ticketsInput,
  typedTicketInput,
} from './input';
import { isClosed } from './from-orders';
import { printCopy, slipsReach } from './print';
import { readRouting } from './routing';
import {
  changeOnce,
  loadStations,
  refuse,
  Refused,
  saveMainStation,
  type Station,
  type Work,
} from './store';
import {
  cancelLines,
  editItems,
  moveItems,
  openTicketsAt,
  renameOrder,
  setCourse,
  takeTicket,
  typeTicket,
} from './tickets';
import {
  readBoard,
  readDone,
  readLockedBoard,
  readItemStates,
  readOpenItems,
  readOrder,
  readSlips,
  readToTell,
} from './views';

export { createKitchenConsumer, kitchenConsumer } from './from-orders';
export { createKitchenSyncKinds, kitchenSyncKinds } from './offline';

type Ctx = Context<StationEnv>;

/** The kitchen itself, or whoever takes orders. */
const COOK: readonly Permission[] = ['kitchen.status', 'kitchen.tickets'];
const COOK_OR_WAITER: readonly Permission[] = [...COOK, 'orders.take'];

function requireAny(permissions: readonly Permission[]): MiddlewareHandler<StationEnv> {
  return async (c, next) => {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    if (!permissions.some((p) => can(principal.role, p))) throw new AppError('FORBIDDEN');
    await next();
  };
}

function idParam(c: Ctx): string {
  const parsed = id.safeParse(c.req.param('id'));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data;
}

const staffIdOf = (principal: Principal) => (principal.kind === 'staff' ? principal.staffId : null);

/** How a refusal from the rules becomes the answer to a screen. */
function orRefuse<T>(
  answer: T | 'not_found' | { refused: string },
): asserts answer is Exclude<T, 'not_found' | { refused: string }> {
  if (answer === 'not_found') throw new AppError('NOT_FOUND');
  if (typeof answer === 'object' && answer !== null && 'refused' in answer) {
    const { refused, ...details } = answer;
    refuse(refused, details);
  }
}

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  const mayManage = requirePermission('docks.manage');

  /** One change: saved whole, once, with its messages, or not at all. */
  async function save<T extends object>(
    c: Ctx,
    action: string,
    request: unknown,
    change: (work: Work & { readonly principal: Principal }) => Promise<T>,
  ): Promise<Response> {
    const session = deps.getSession(c);
    const principal = getPrincipal(c);
    const changeId = c.get('recordId');
    if (principal === undefined || changeId === undefined) throw new AppError('UNAUTHORIZED');
    try {
      const { answer, repeat } = await deps.dataDb.withTenant(session, (tx) => {
        const work = {
          tx,
          session,
          principal,
          changeId,
          staffId: staffIdOf(principal),
          now: now(),
          printing: deps.callDock(c, 'printing', printingCalls, tx),
        };
        return changeOnce(work, action, [c.req.path, request], () => change(work));
      });
      if (repeat) c.header('X-Idempotent-Replay', 'true');
      return c.json(answer);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }

  // Reading

  const pagedInput = (c: Ctx) => pageInput.parse(c.req.query());

  app.get('/board', async (c) => {
    const session = deps.getSession(c);
    const input = boardInput.parse(c.req.query());
    return c.json(
      await deps.dataDb.withTenant(session, async (tx) => {
        const board = await readBoard(tx, session, input, now());
        const printing = deps.callDock(c, 'printing', printingCalls, tx);
        return { ...board, slips: await slipsReach(printing, board.stations) };
      }),
    );
  });
  app.get('/done', async (c) => {
    const [session, input] = [deps.getSession(c), pagedInput(c)];
    return c.json(
      await deps.dataDb.withTenant(session, (tx) => readDone(tx, session, input, now())),
    );
  });
  app.get('/to-tell', async (c) => {
    const [session, input] = [deps.getSession(c), pagedInput(c)];
    return c.json(
      await deps.dataDb.withTenant(session, (tx) => readToTell(tx, session, input, now())),
    );
  });
  app.get('/slips', async (c) => {
    const [session, input] = [deps.getSession(c), pagedInput(c)];
    return c.json(
      await deps.dataDb.withTenant(session, (tx) => readSlips(tx, session, input, now())),
    );
  });
  app.get('/orders/:id', async (c) => {
    const [session, orderId] = [deps.getSession(c), idParam(c)];
    return c.json(
      await deps.dataDb.withTenant(session, (tx) => readOrder(tx, session, orderId, now())),
    );
  });
  app.get('/stations', async (c) => {
    const session = deps.getSession(c);
    return c.json(
      await deps.dataDb.withTenant(session, async (tx) => {
        const stations = await loadStations(tx, session);
        const printing = deps.callDock(c, 'printing', printingCalls, tx);
        return { stations, slips: await slipsReach(printing, stations) };
      }),
    );
  });
  /** The menu with the station of each item, for choosing where things are made. */
  app.get('/routing', async (c) => {
    const session = deps.getSession(c);
    return c.json(
      await deps.dataDb.withTenant(session, (tx) =>
        readRouting(tx, session, deps.callDock(c, 'menu', menuCalls, tx)),
      ),
    );
  });

  // Stations

  const stationsNow = async ({ tx, session }: Work, changed: string) => {
    tellScreens(session, kitchenManifest, changed);
    return { stations: await loadStations(tx, session) };
  };
  const nameTaken = (stations: readonly Station[], name: string, except?: string) =>
    stations.some((s) => s.id !== except && s.name.toLowerCase() === name.toLowerCase());

  app.post('/stations', mayManage, async (c) => {
    const input = await readJson(c, newStationInput);
    return save(c, 'add_station', input, async (work) => {
      const { tx, session, principal } = work;
      const { tenantId } = session;
      await saveMainStation(tx, session);
      const stations = await loadStations(tx, session);
      if (stations.length >= MAX_STATIONS) refuse('too_many_stations');
      if (nameTaken(stations, input.name)) refuse('name_taken');
      if (!input.screen && !input.slip && !input.spoken) refuse('needs_an_output');
      const added = await tx
        .insert(t.stations)
        .values({
          tenantId,
          ...input,
          position: sql`(SELECT coalesce(max(position), 0) + 1 FROM dk_kitchen_stations
                          WHERE tenant_id = ${tenantId})`,
        })
        .onConflictDoNothing({ target: [t.stations.tenantId, t.stations.id] })
        .returning({ id: t.stations.id });
      if (added.length === 0) refuse('id_used');
      if ((await tx.$count(t.stations, eq(t.stations.tenantId, tenantId))) > MOST_STATIONS_KEPT) {
        refuse('archive_full', { most: MOST_STATIONS_KEPT });
      }
      await recordActivity(tx, principal, { action: 'kitchen.station_added', recordId: input.id });
      return stationsNow(work, input.id);
    });
  });

  app.patch('/stations/:id', mayManage, async (c) => {
    const [stationId, input] = [idParam(c), await readJson(c, stationInput)];
    return save(c, 'change_station', input, async (work) => {
      const { tx, session, principal } = work;
      await saveMainStation(tx, session);
      const stations = await loadStations(tx, session);
      const station = stations.find((s) => s.id === stationId);
      if (station === undefined) throw new AppError('NOT_FOUND');
      if (input.name !== undefined && nameTaken(stations, input.name, stationId)) {
        refuse('name_taken');
      }
      const after = { ...station, ...input };
      if (!after.screen && !after.slip && !after.spoken) refuse('needs_an_output');
      await tx
        .update(t.stations)
        .set({ ...input, updatedAt: work.now })
        .where(and(eq(t.stations.tenantId, session.tenantId), eq(t.stations.id, stationId)));
      await recordActivity(tx, principal, {
        action: 'kitchen.station_changed',
        recordId: stationId,
        details: {
          changed: Object.keys(input).map((key) => key.toLowerCase()),
          outputs: (['screen', 'slip', 'spoken'] as const).filter((key) => after[key]),
        },
      });
      return stationsNow(work, stationId);
    });
  });

  /** What it made goes to the category's station or the main one from now on. */
  app.post('/stations/:id/archive', mayManage, async (c) => {
    const stationId = idParam(c);
    return save(c, 'archive_station', null, async (work) => {
      const { tx, session, principal } = work;
      const station = (await loadStations(tx, session)).find((s) => s.id === stationId);
      if (station === undefined) throw new AppError('NOT_FOUND');
      if (station.main) refuse('main_station');
      const openTickets = await openTicketsAt(tx, session, stationId);
      if (openTickets > 0) refuse('station_busy', { openTickets });
      await tx
        .update(t.stations)
        .set({ archivedAt: work.now, updatedAt: work.now })
        .where(and(eq(t.stations.tenantId, session.tenantId), eq(t.stations.id, stationId)));
      await tx
        .update(t.routes)
        .set({ stationId: null, updatedAt: work.now })
        .where(and(eq(t.routes.tenantId, session.tenantId), eq(t.routes.stationId, stationId)));
      await recordActivity(tx, principal, {
        action: 'kitchen.station_archived',
        recordId: stationId,
      });
      return stationsNow(work, stationId);
    });
  });

  /** For tickets from now on. What the kitchen already has stays where it is. */
  app.put('/routing', mayManage, async (c) => {
    const input = await readJson(c, routingInput);
    return save(c, 'change_routing', input, async (work) => {
      const { tx, session, principal } = work;
      await saveMainStation(tx, session);
      const inUse = new Set((await loadStations(tx, session)).map((s) => s.id));
      if (input.routes.some((r) => r.stationId !== null && !inUse.has(r.stationId))) {
        refuse('station_gone');
      }
      await tx
        .insert(t.routes)
        .values(
          input.routes.map(({ kind, targetId, stationId }) => ({
            tenantId: session.tenantId,
            id: targetId,
            kind,
            stationId,
            updatedAt: work.now,
          })),
        )
        .onConflictDoUpdate({
          target: [t.routes.tenantId, t.routes.id],
          set: {
            kind: sql`excluded.kind`,
            stationId: sql`excluded.station_id`,
            updatedAt: work.now,
          },
        });
      await recordActivity(tx, principal, {
        action: 'kitchen.routing_changed',
        details: { count: input.routes.length },
      });
      tellScreens(session, kitchenManifest, session.tenantId);
      return { saved: input.routes.length };
    });
  });

  // Tickets

  /** Alone, or when an order comes in some other way: staff type what to make. */
  app.post('/tickets', requireAny(COOK_OR_WAITER), async (c) => {
    const input = await readJson(c, typedTicketInput);
    return save(c, 'type_ticket', input, async (work) => {
      const { tx, session } = work;
      const inUse = new Set((await loadStations(tx, session)).map((s) => s.id));
      if (input.lines.some((l) => l.stationId !== null && !inUse.has(l.stationId))) {
        refuse('station_gone');
      }
      const answer = await typeTicket(work, input);
      if ('refused' in answer) {
        if (answer.refused === 'not_found') throw new AppError('NOT_FOUND');
        return refuse(answer.refused);
      }
      return { ticketId: input.id, orderId: answer.orderId };
    });
  });

  app.post('/orders/:id/cancel', requireAny(COOK_OR_WAITER), async (c) => {
    const [orderId, input] = [idParam(c), await readJson(c, cancelInput)];
    return save(c, 'cancel_lines', input, async (work) => {
      const { tx, session, principal } = work;
      const [order] = await tx
        .select({ typed: t.orders.typed })
        .from(t.orders)
        .where(and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.id, orderId)));
      if (order === undefined) throw new AppError('NOT_FOUND');
      // Cancelled only here, it would stay on the order and on the bill.
      if (!order.typed) refuse('not_typed_here');
      const lines = await tx
        .selectDistinct({ lineId: t.items.lineId })
        .from(t.items)
        .where(
          and(
            eq(t.items.tenantId, session.tenantId),
            eq(t.items.orderId, orderId),
            inArray(t.items.lineId, input.lineIds),
          ),
        );
      if (lines.length < input.lineIds.length) throw new AppError('NOT_FOUND');
      await cancelLines(work, { orderId, ...input });
      await recordActivity(tx, principal, {
        action: 'kitchen.lines_cancelled',
        recordId: orderId,
        details: { count: input.lineIds.length },
      });
      return { lineIds: input.lineIds };
    });
  });

  for (const [path, held] of [
    ['hold', true],
    ['release', false],
  ] as const) {
    app.post(`/orders/:id/${path}`, requireAny(COOK_OR_WAITER), async (c) => {
      const [orderId, { course }] = [idParam(c), await readJson(c, courseInput)];
      return save(c, `${path}_course`, course, async (work) => {
        const answer = await setCourse(work, { orderId, course, held });
        if ('refused' in answer) {
          if (answer.refused === 'not_found') throw new AppError('NOT_FOUND');
          return refuse(answer.refused, { lineIds: answer.lineIds });
        }
        return answer;
      });
    });
  }

  /** Tickets that a change must find all of, or it changes nothing. */
  async function allTickets({ tx, session }: Work, ticketIds: readonly string[]) {
    const mine = and(
      eq(t.tickets.tenantId, session.tenantId),
      inArray(t.tickets.id, [...ticketIds]),
    );
    const found = await tx.select().from(t.tickets).where(mine);
    if (found.length < ticketIds.length) throw new AppError('NOT_FOUND');
    for (const orderId of new Set(found.map((f) => f.orderId))) {
      tellScreens(session, kitchenManifest, orderId);
    }
    return { found, mine };
  }

  /** "Told kitchen": the waiter has said it aloud. */
  app.post('/tickets/told', requireAny(COOK_OR_WAITER), async (c) => {
    const input = await readJson(c, ticketsInput);
    return save(c, 'tell_kitchen', input, async (work) => {
      const { found, mine } = await allTickets(work, input.ticketIds);
      if (found.some((f) => !f.toTell)) refuse('nothing_to_tell');
      await work.tx
        .update(t.tickets)
        .set({ toldAt: work.now, toldBy: work.staffId })
        .where(and(mine, isNull(t.tickets.toldAt)));
      return { ticketIds: input.ticketIds };
    });
  });

  /** The cook has seen that something was cancelled. */
  app.post('/tickets/seen', requireAny(COOK), async (c) => {
    const input = await readJson(c, ticketsInput);
    return save(c, 'see_cancelled', input, async (work) => {
      const { found, mine } = await allTickets(work, input.ticketIds);
      if (found.some((f) => f.mark !== 'cancelled')) refuse('not_cancelled');
      await work.tx
        .update(t.tickets)
        .set({ doneAt: work.now })
        .where(and(mine, isNull(t.tickets.doneAt)));
      return { ticketIds: input.ticketIds };
    });
  });

  app.post('/tickets/:id/copy', requireAny(COOK_OR_WAITER), async (c) => {
    const ticketId = idParam(c);
    return save(c, 'copy_slip', null, async (work) => {
      await allTickets(work, [ticketId]);
      const slipId = randomUUID();
      const printed = await printCopy(work, ticketId);
      if (typeof printed === 'object') refuse(printed.refused);
      await work.tx.insert(t.slips).values({
        tenantId: work.session.tenantId,
        id: slipId,
        ticketId,
        copy: true,
        createdAt: work.now,
        handedAt: printed === 'taken' ? work.now : null,
      });
      return { slipId };
    });
  });

  app.post('/slips/printed', requireAny(COOK_OR_WAITER), async (c) => {
    const input = await readJson(c, slipsInput);
    return save(c, 'slips_printed', input, async ({ tx, session, now: printedAt }) => {
      const mine = and(eq(t.slips.tenantId, session.tenantId), inArray(t.slips.id, input.slipIds));
      if ((await tx.$count(t.slips, mine)) < input.slipIds.length) throw new AppError('NOT_FOUND');
      await tx
        .update(t.slips)
        .set({ printedAt })
        .where(and(mine, isNull(t.slips.printedAt)));
      return { slipIds: input.slipIds };
    });
  });

  // Items

  app.post('/items/move', requireAny(COOK_OR_WAITER), async (c) => {
    const input = await readJson(c, moveInput);
    const principal = getPrincipal(c);
    // Whoever carries it out may say it was served. How far the cooking is, only the kitchen says.
    if (
      input.to !== 'served' &&
      (principal === undefined || !can(principal.role, 'kitchen.status'))
    ) {
      throw new AppError('FORBIDDEN');
    }
    return save(c, 'move_items', input, async (work) => {
      const answer = await moveItems(work, input.to, input.items);
      orRefuse(answer);
      const orders = deps.callDock(c, 'orders', ordersCalls, work.tx);
      let orderClosed = false;
      for (const orderId of answer.recalled) {
        const order = await orders.readOrder({ orderId });
        orderClosed ||= order.ok && isClosed(order.value);
      }
      return { state: input.to, ...(orderClosed ? { orderClosed } : {}) };
    });
  });

  app.post('/items/more-time', requirePermission('kitchen.status'), async (c) => {
    const input = await readJson(c, moreTimeInput);
    return save(c, 'more_time', input, async (work) => {
      const change = { addMinutes: input.minutes, most: MAX_EXTRA_MINUTES };
      const answer = await editItems(work, input.itemIds, change);
      orRefuse(answer);
      return { itemIds: input.itemIds };
    });
  });

  /** Tells the waiter that something is wrong, or that it is solved. */
  app.post('/items/problem', requireAny(COOK_OR_WAITER), async (c) => {
    const input = await readJson(c, problemInput);
    return save(c, 'flag_problem', input, async (work) => {
      const answer = await editItems(work, input.itemIds, {
        problemAt: input.problem === null ? null : work.now,
        problemNote: input.problem?.note ?? null,
      });
      orRefuse(answer);
      return { itemIds: input.itemIds };
    });
  });

  /** Menu keeps what is sold out, and its rules apply. Without Menu there is nothing to mark. */
  app.post('/sold-out', requirePermission('stock.mark'), async (c) => {
    const input = await readJson(c, soldOutInput);
    const changeId = c.get('recordId');
    if (changeId === undefined) throw new AppError('RECORD_ID_REQUIRED');
    const answer = await deps.callDock(c, 'menu', menuCalls).markSoldOut({ changeId, ...input });
    return answer.ok ? c.json(answer.value) : c.json({ refusal: answer.refusal }, 409);
  });
}

const boardInput = pageInput.extend({ station: id.optional() });

/** The board on a kitchen screen that is locked. */
const registerLockedRoutes =
  (now: () => Date): NonNullable<DockDefinition['registerLockedRoutes']> =>
  (app, deps) =>
    app.get('/board', async (c) => {
      const session = deps.getSession(c);
      const input = boardInput.parse(c.req.query());
      return c.json(
        await deps.dataDb.withTenant(session, (tx) => readLockedBoard(tx, session, input, now())),
      );
    });

const workOf = (
  { tx, session, caller, callDock }: AnswerContext,
  changeId: string,
  now: () => Date,
): Work => ({
  tx,
  session,
  changeId,
  now: now(),
  staffId: caller.kind === 'staff' ? staffIdOf(caller.principal) : null,
  printing: callDock('printing', printingCalls),
});
const no = <R extends string>(reason: R) => ({ ok: false, refusal: { reason } }) as const;

export function createKitchenDock({ now = () => new Date() }: { now?: () => Date } = {}) {
  return defineDock({
    manifest: kitchenManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    registerLockedRoutes: registerLockedRoutes(now),
    whenReadOnly: {
      finishes: [
        'POST /orders/:id/cancel',
        'POST /orders/:id/hold',
        'POST /orders/:id/release',
        'POST /tickets/told',
        'POST /tickets/seen',
        'POST /tickets/:id/copy',
        'POST /slips/printed',
        'POST /items/move',
        'POST /items/more-time',
        'POST /items/problem',
      ],
    },
    setup: {
      changeLog: 'dk_kitchen_changes',
      routes: [
        'GET /stations',
        'GET /routing',
        'POST /stations',
        'PATCH /stations/:id',
        'POST /stations/:id/archive',
        'PUT /routing',
      ],
      async steps({ tx, session, states }) {
        const stations = (await loadStations(tx, session)).length;
        const list: DockSetupStep[] = [
          {
            screen: 'stations',
            title: 'Kitchen stations',
            detail:
              stations === 1 ? 'One main kitchen. Add more if you need' : `${stations} stations`,
            // The main one is there from the start.
            done: true,
          },
        ];
        // With Orders on, the practice order comes through there.
        if (states['orders'] === 'on') return list;
        const practised = and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.practice, true));
        const [made] = await tx
          .select({ id: t.orders.id })
          .from(t.orders)
          .where(practised)
          .limit(1);
        list.push({
          screen: 'board/practice',
          title: 'Send a practice ticket',
          detail: made === undefined ? 'It is never counted' : 'Sent',
          done: made !== undefined,
          afterApproval: true,
        });
        return list;
      },
    },
    offers: answerCalls(kitchenCalls)({
      takeTicket: {
        staff: 'orders.take',
        async answer(context, { changeId, ...ticket }) {
          const work = workOf(context, changeId, now);
          const taken = await takeTicket(work, {
            ...ticket,
            typed: false,
            practice: ticket.practice === true,
          });
          return taken === 'id_used'
            ? no('id_used')
            : { ok: true, value: { ticketId: ticket.ticketId } };
        },
      },
      cancelLines: {
        staff: 'orders.take',
        async answer(context, { changeId, ...input }) {
          const done = await cancelLines(workOf(context, changeId, now), input);
          return done === 'id_used'
            ? no('id_used')
            : { ok: true, value: { lineIds: input.lineIds } };
        },
      },
      renameOrders: {
        staff: 'orders.take',
        async answer(context, { changeId, orderIds, label }) {
          const work = workOf(context, changeId, now);
          for (const orderId of orderIds) await renameOrder(work, orderId, label);
          return { ok: true, value: { orderIds } };
        },
      },
      holdCourse: {
        staff: 'orders.take',
        async answer(context, { changeId, ...input }) {
          const done = await setCourse(workOf(context, changeId, now), { ...input, held: true });
          if (!('refused' in done)) return { ok: true, value: done };
          if (done.refused === 'not_found') return no('not_found');
          return { ok: false, refusal: { reason: 'already_started', lineIds: done.lineIds } };
        },
      },
      releaseCourse: {
        staff: 'orders.take',
        async answer(context, { changeId, ...input }) {
          const done = await setCourse(workOf(context, changeId, now), { ...input, held: false });
          return 'refused' in done ? no('not_found') : { ok: true, value: done };
        },
      },
      readItemStates: {
        staff: 'any_role',
        answer: ({ tx, session }, { orderIds }) => readItemStates(tx, session, orderIds),
      },
    }),
    openItems: ({ dataDb, session }) =>
      dataDb.withTenant(session, (tx) => readOpenItems(tx, session)),
  });
}
export const kitchenDock = createKitchenDock();
