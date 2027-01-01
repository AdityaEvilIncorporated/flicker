import { defineDock, type DockDefinition, type DockRouteDeps } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { billingCalls, menuCalls, paymentsCalls } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { showCustomerPhone } from '@flicker/station/customers';
import { tellScreens } from '@flicker/station/live';
import { codesForPlaces } from '@flicker/station/public';
import { can, getPrincipal, requirePermission, type Principal } from '@flicker/station/staff';
import { desc, eq } from 'drizzle-orm';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import * as t from '../db/schema';
import { cateringManifest } from '../manifest';
import { mayCharge, NO_TAX, taxClassesOn, type Tax } from '../rules';
import {
  addEvent,
  addPayment,
  cancelEvent,
  saveVersion,
  sendVersion,
  setNotes,
  undoPayment,
} from './changes';
import {
  cancelInput,
  dayQuery,
  eventInput,
  id as idText,
  monthQuery,
  notesInput,
  paymentInput,
  sendInput,
  undoInput,
  versionInput,
} from './input';
import { eventsAsked, eventsOfMonth, eventsOnDay, eventsToCome } from './lists';
import { registerCateringDinerRoutes, registerCateringPublicRoutes } from './public';
import {
  aboutOf,
  readEvent,
  Refused,
  viewEvent,
  viewList,
  viewSheet,
  type Act,
  type Ask,
} from './store';

export type { EventView, ListedEvent, PaymentView, Sheet, VersionView } from './store';

type Ctx = Context<StationEnv>;
/** Turning the dock off names this many events and counts the rest. */
const OPEN_LISTED = 50;
/** Dishes of the menu that are suggested while typing. */
const DISHES_LISTED = 500;

function param(c: Ctx, name: string): string {
  const parsed = idText.safeParse(c.req.param(name));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data;
}
function queryOf<S extends z.ZodType>(c: Ctx, schema: S): z.output<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new AppError('VALIDATION_FAILED');
  return parsed.data;
}
function principalOf(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}
/** The sheet is for everybody who works on the event, and no single right is held by all of them. */
const mayWork: MiddlewareHandler<StationEnv> = async (c, next) => {
  const { role } = principalOf(c);
  if (!can(role, 'stock.mark') && !can(role, 'customers.use')) throw new AppError('FORBIDDEN');
  await next();
};

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  /** Cashiers, managers and owners: whoever keeps the list of customers. */
  const maySee = requirePermission('customers.use');
  /** Whoever sets the prices, also those of one outlet. */
  const mayQuote = requirePermission('outlets.prices');
  const mayTakeMoney = requirePermission('payments.record');
  const mayGiveBack = requirePermission('payments.reverse');

  const look = async (c: Ctx, work: (ask: Ask) => Promise<object>): Promise<Response> => {
    const session = deps.getSession(c);
    return c.json(await deps.dataDb.withTenant(session, (tx) => work({ tx, session, at: now() })));
  };
  const view = async (ask: Ask, eventId: string) => {
    const whole = await readEvent(ask, eventId);
    const others = await eventsOnDay(ask, whole.current.eventDay, eventId);
    return { event: await viewEvent(ask, whole, others) };
  };
  /** One change in one transaction. The answer is the event as it is then. */
  async function change(
    c: Ctx,
    eventId: string,
    work: (act: Act) => Promise<{ readonly repeat: boolean }>,
  ): Promise<Response> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    try {
      const { repeat, body } = await deps.dataDb.withTenant(session, async (tx) => {
        const act: Act = {
          ...{ tx, session, at: now() },
          staffId: principal.kind === 'staff' ? principal.staffId : null,
          deviceId: principal.kind === 'staff' ? principal.device.id : null,
          payments: deps.callDock(c, 'payments', paymentsCalls, tx),
          log: (activity) => recordActivity(tx, principal, activity),
        };
        const done = await work(act);
        return { repeat: done.repeat, body: await view(act, eventId) };
      });
      if (repeat) c.header('X-Idempotent-Replay', 'true');
      else tellScreens(session, cateringManifest, eventId);
      return c.json(body);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }
  /** Asked before the transaction: the GST number is in another database. */
  const taxOf = async (c: Ctx): Promise<Tax> => {
    if (((await deps.readBusiness(c))?.gstin ?? null) === null) return 'no_gstin';
    const told = await deps.callDock(c, 'billing', billingCalls).readRegime({});
    const regime = told.ok ? told.value.regime : null;
    return regime === 'composition' || regime === 'regular' ? regime : 'unknown';
  };

  // Looking

  app.get('/events', maySee, (c) => {
    const { month } = queryOf(c, monthQuery);
    return look(c, async (ask) => ({
      today: businessDate(ask.at),
      events: await viewList(ask, await eventsOfMonth(ask, month)),
      asked: await viewList(ask, await eventsAsked(ask)),
    }));
  });
  app.get('/day', maySee, (c) => {
    const { day } = queryOf(c, dayQuery);
    return look(c, async (ask) => ({ events: await viewList(ask, await eventsOnDay(ask, day)) }));
  });
  app.get('/events/:id', maySee, (c) => {
    const id = param(c, 'id');
    return look(c, (ask) => view(ask, id));
  });

  /** What helps to write a quote: the menu, if it is on, and how the last one was written. */
  app.get('/form', mayQuote, async (c) => {
    const tax = await taxOf(c);
    const menu = await deps.callDock(c, 'menu', menuCalls).readMenu({ channel: 'parcel' });
    const dishes = menu.ok
      ? menu.value.categories
          .flatMap((one) => one.items)
          .map(({ name, soldBy, unitPaise }) => ({
            name,
            unitPaise: soldBy === 'piece' ? unitPaise : null,
          }))
      : [];
    return look(c, async ({ tx, session, at }) => {
      const v = t.versions;
      const [last] = await tx
        .select({ terms: v.terms, taxClass: v.taxClass })
        .from(v)
        .where(eq(v.tenantId, session.tenantId))
        .orderBy(desc(v.createdAt), desc(v.id))
        .limit(1);
      const taxClasses = mayCharge(tax) ? taxClassesOn(businessDate(at)) : [NO_TAX];
      return {
        today: businessDate(at),
        dishes: dishes.slice(0, DISHES_LISTED),
        terms: last?.terms ?? null,
        tax,
        taxClasses,
        /** Null when there is a choice and nobody made it yet. */
        taxClass:
          last !== undefined && taxClasses.includes(last.taxClass)
            ? last.taxClass
            : mayCharge(tax)
              ? null
              : NO_TAX,
      };
    });
  });

  app.get('/sheets', mayWork, (c) =>
    look(c, async (ask) => {
      const booked = (await eventsToCome(ask)).filter((one) => one.agreed !== undefined);
      const sheets = booked.map(viewSheet);
      return {
        today: businessDate(ask.at),
        sheets: sheets.sort((a, b) => a.day.localeCompare(b.day) || a.minute - b.minute),
      };
    }),
  );
  app.get('/sheets/:id', mayWork, (c) => {
    const id = param(c, 'id');
    return look(c, async (ask) => {
      const whole = await readEvent(ask, id);
      // What nobody agreed to is not cooked.
      if (whole.agreed === undefined || whole.event.cancelledAt !== null)
        throw new AppError('NOT_FOUND');
      return { sheet: viewSheet(whole) };
    });
  });

  // Quoting

  app.post('/events', mayQuote, async (c) => {
    const input = await readJson(c, eventInput);
    const tax = await taxOf(c);
    return change(c, input.id, (act) => addEvent(act, input, tax));
  });
  app.post('/events/:id/versions', mayQuote, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, versionInput);
    const tax = await taxOf(c);
    return change(c, id, (act) => saveVersion(act, id, input, tax));
  });
  app.post('/events/:id/send', mayQuote, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, sendInput);
    const tax = await taxOf(c);
    return change(c, id, (act) => sendVersion(act, id, input, tax));
  });
  app.post('/events/:id/notes', mayQuote, async (c) => {
    const id = param(c, 'id');
    const { notes } = await readJson(c, notesInput);
    return change(c, id, (act) => setNotes(act, id, notes));
  });
  app.post('/events/:id/cancel', mayQuote, async (c) => {
    const id = param(c, 'id');
    const { reason } = await readJson(c, cancelInput);
    return change(c, id, (act) => cancelEvent(act, id, reason));
  });

  /** The customer's page, and their number to send it to. Each look at a number is in the log. */
  app.post('/events/:id/link', mayQuote, async (c) => {
    const id = param(c, 'id');
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const answer = await deps.dataDb.withTenant(session, async (tx) => {
      const whole = await readEvent({ tx, session, at: now() }, id);
      if (whole.sent === undefined) throw new AppError('CONFLICT');
      const [place] = await codesForPlaces(tx, session, [session.tenantId]);
      if (place === undefined) throw new AppError('CONFLICT');
      const phone = await showCustomerPhone(tx, principal, whole.event.customerId);
      return {
        ...{ place: place.code, event: whole.event.code, phone },
        title: aboutOf(whole.sent)?.title ?? '',
      };
    });
    return c.json(answer);
  });

  // Money

  app.post('/events/:id/payments', mayTakeMoney, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, paymentInput);
    if (input.kind === 'refund' && !can(principalOf(c).role, 'payments.reverse'))
      throw new AppError('FORBIDDEN');
    return change(c, id, (act) => addPayment(act, id, input));
  });
  app.post('/events/:id/payments/:paymentId/undo', mayGiveBack, async (c) => {
    const [id, paymentId] = [param(c, 'id'), param(c, 'paymentId')];
    const input = await readJson(c, undoInput);
    return change(c, id, (act) => undoPayment(act, id, paymentId, input));
  });
}

/** Tests give their own clock. */
export function createCateringDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): DockDefinition {
  return defineDock({
    manifest: cateringManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    registerPublicRoutes: (app, deps) => registerCateringPublicRoutes(app, deps, now),
    registerDinerRoutes: (app, deps) => registerCateringDinerRoutes(app, deps, now),
    // What was agreed is still cooked and paid, or called off. Nothing new is quoted or agreed.
    whenReadOnly: {
      finishes: [
        'POST /events/:id/notes',
        'POST /events/:id/cancel',
        'POST /events/:id/link',
        'POST /events/:id/payments',
        'POST /events/:id/payments/:paymentId/undo',
      ],
      publicPages: ['GET /events/:event'],
    },
    async openItems({ session, dataDb }) {
      const open = await dataDb.withTenant(session, async (tx) => {
        const ask = { tx, session, at: now() };
        return viewList(ask, await eventsToCome(ask));
      });
      return {
        items: open.slice(0, OPEN_LISTED).map(({ id, title }) => ({
          ...{ kind: 'event', id, label: title ?? 'Event of a deleted customer' },
        })),
        total: open.length,
      };
    },
  });
}

export const cateringDock = createCateringDock();
