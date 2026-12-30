import { defineDock, type DockDefinition } from '@flicker/dock-sdk';
import { isOpenOrder } from '@flicker/schemas';
import { countCodes } from '@flicker/station/public';
import { readSettings } from '@flicker/station/settings';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { dkQrCalls, dkQrOrders, dkQrPlaces, dkQrPracticePlaces, dkQrSittings } from '../db/schema';
import { qrManifest } from '../manifest';
import { onTick, qrOffers, registerCallDinerRoutes, registerCallStaffRoutes } from './calls';
import {
  registerChangeDinerRoutes,
  registerChangeStaffRoutes,
  registerDisputeDinerRoutes,
  registerDisputeStaffRoutes,
} from './changes';
import { registerCartDinerRoutes } from './cart';
import { OPEN_ITEMS_LISTED } from './common';
import { registerOrderDinerRoutes, registerOrderStaffRoutes } from './orders';
import { registerPlacePublicRoutes, registerPlaceRoutes } from './places';
import { registerStateDinerRoute } from './state';

export interface QrDockOptions {
  /** The server's clock, for waiter calls. Tests pass a pretend one. */
  readonly now?: () => Date;
}

export function createQrDock({ now = () => new Date() }: QrDockOptions = {}): DockDefinition {
  return defineDock({
    manifest: qrManifest,
    registerRoutes(app, deps) {
      registerPlaceRoutes(app, deps);
      registerOrderStaffRoutes(app, deps);
      registerChangeStaffRoutes(app, deps);
      registerDisputeStaffRoutes(app, deps);
      registerCallStaffRoutes(app, deps, now);
    },
    whenReadOnly: {
      finishes: [
        'POST /orders/:orderId/accept',
        'POST /orders/:orderId/reject',
        'PATCH /orders/:orderId/stage',
        'POST /orders/:orderId/mark-paid',
        'POST /orders/:orderId/withdraw',
        // What staff asked the guests before is answered. A new question is not asked.
        'POST /orders/:orderId/changes/:changeId/agree',
        'POST /orders/:orderId/changes/:changeId/decline',
        'POST /orders/:orderId/changes/:changeId/confirm',
        'POST /orders/:orderId/changes/:changeId/withdraw',
        'POST /orders/:orderId/disputes',
        'POST /orders/:orderId/disputes/:disputeId/close',
        'POST /calls/:callId/cancel',
        'POST /calls/:callId/take',
        'POST /calls/:callId/done',
        'POST /places/:placeId/free',
      ],
      // A guest who loads the page again must find the order that is still open.
      publicPages: ['GET /place'],
    },
    registerPublicRoutes(app, deps) {
      registerPlacePublicRoutes(app, deps);
    },
    registerDinerRoutes(app, deps) {
      registerCartDinerRoutes(app, deps);
      registerOrderDinerRoutes(app, deps);
      registerChangeDinerRoutes(app, deps);
      registerDisputeDinerRoutes(app, deps, now);
      registerCallDinerRoutes(app, deps, now);
      registerStateDinerRoute(app, deps, now);
    },
    offers: qrOffers,
    setup: {
      routes: [
        'GET /places',
        'POST /places',
        'PATCH /places/:placeId',
        'POST /places/:placeId/archive',
        'POST /places/codes',
        'POST /places/:placeId/code/replace',
      ],
      async steps({ tx, session, states }) {
        const places = await tx.$count(
          dkQrPlaces,
          and(
            eq(dkQrPlaces.tenantId, session.tenantId),
            eq(dkQrPlaces.active, true),
            eq(dkQrPlaces.practice, false),
          ),
        );
        const practiceIds = await tx
          .select({ id: dkQrPracticePlaces.id })
          .from(dkQrPracticePlaces)
          .where(eq(dkQrPracticePlaces.tenantId, session.tenantId));
        const codes = await countCodes(
          tx,
          session,
          practiceIds.map((p) => p.id),
        );
        // Where table orders go to WhatsApp, none can come back here.
        const toWhatsapp = (await readSettings(tx, session, qrManifest)).tableOrdersOnWhatsapp;
        const [practised] = await tx
          .select({ id: dkQrOrders.id })
          .from(dkQrOrders)
          .where(
            and(
              eq(dkQrOrders.tenantId, session.tenantId),
              eq(dkQrOrders.practice, true),
              eq(dkQrOrders.status, 'accepted'),
            ),
          )
          .limit(1);
        const done = practised !== undefined;
        return [
          {
            screen: 'places',
            title: 'Print your QR codes',
            detail:
              codes > 0
                ? `${codes} ${codes === 1 ? 'code' : 'codes'} made`
                : places === 0 && states['tables'] !== 'on'
                  ? 'Add your tables, then print a code for each'
                  : 'One for each table',
            done: codes > 0,
          },
          ...(toWhatsapp === true
            ? []
            : [
                {
                  screen: 'places/practice',
                  title: 'Practise an order by QR',
                  detail: done ? 'Done' : 'With your own phone',
                  done,
                  afterApproval: true,
                  needsOrdering: true,
                },
              ]),
        ];
      },
    },
    onTick,
    async openItems({ dataDb, session }) {
      const candidates = await dataDb.withTenant(session, (tx) =>
        tx
          .select({
            id: dkQrOrders.id,
            status: dkQrOrders.status,
            storage: dkQrOrders.storage,
            stage: dkQrOrders.stage,
            markedPaid: dkQrOrders.markedPaid,
            placeName: dkQrOrders.placeName,
          })
          .from(dkQrOrders)
          .leftJoin(
            dkQrSittings,
            and(
              eq(dkQrSittings.tenantId, dkQrOrders.tenantId),
              eq(dkQrSittings.id, dkQrOrders.sittingId),
            ),
          )
          .where(
            and(
              eq(dkQrOrders.tenantId, session.tenantId),
              // Of a party that left without paying, only the record stays.
              or(
                eq(dkQrOrders.status, 'waiting'),
                and(eq(dkQrOrders.storage, 'kept'), isNull(dkQrSittings.endedAt)),
              ),
            ),
          )
          .orderBy(desc(dkQrOrders.sentAt), desc(dkQrOrders.id)),
      );
      const calls = await dataDb.withTenant(session, (tx) =>
        tx
          .select({ id: dkQrCalls.id, placeName: dkQrCalls.placeName })
          .from(dkQrCalls)
          .where(and(eq(dkQrCalls.tenantId, session.tenantId), isNull(dkQrCalls.closedAt)))
          .orderBy(desc(dkQrCalls.openedAt), desc(dkQrCalls.id)),
      );
      const open = candidates.filter(
        (o) =>
          o.status === 'waiting' ||
          (o.storage === 'kept' && isOpenOrder({ stage: o.stage, markedPaid: o.markedPaid })),
      );
      return {
        items: [
          ...open.map((o) => ({
            kind: o.status === 'waiting' ? 'waiting_order' : 'kept_order',
            id: o.id,
            label: o.placeName,
          })),
          ...calls.map((call) => ({ kind: 'waiter_call', id: call.id, label: call.placeName })),
        ].slice(0, OPEN_ITEMS_LISTED),
        total: open.length + calls.length,
      };
    },
  });
}

export const qrDock = createQrDock();
export { createQrEventConsumer, qrEventConsumer } from './events';
export { qrSyncKinds } from './offline';
