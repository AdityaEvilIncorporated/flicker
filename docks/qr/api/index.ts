import { defineDock, type DockDefinition } from '@flicker/dock-sdk';
import { isOpenOrder } from '@flicker/schemas';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { dkQrOrders, dkQrSittings } from '../db/schema';
import { qrManifest } from '../manifest';
import { qrOffers } from './calls';
import { registerCartDinerRoutes } from './cart';
import { OPEN_ITEMS_LISTED } from './common';
import { registerOrderDinerRoutes, registerOrderStaffRoutes } from './orders';
import { registerPlacePublicRoutes, registerPlaceRoutes } from './places';

export function createQrDock(): DockDefinition {
  return defineDock({
    manifest: qrManifest,
    registerRoutes(app, deps) {
      registerPlaceRoutes(app, deps);
      registerOrderStaffRoutes(app, deps);
    },
    registerPublicRoutes(app, deps) {
      registerPlacePublicRoutes(app, deps);
    },
    registerDinerRoutes(app, deps) {
      registerCartDinerRoutes(app, deps);
      registerOrderDinerRoutes(app, deps);
    },
    offers: qrOffers,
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
      const open = candidates.filter(
        (o) =>
          o.status === 'waiting' ||
          (o.storage === 'kept' && isOpenOrder({ stage: o.stage, markedPaid: o.markedPaid })),
      );
      return {
        items: open.slice(0, OPEN_ITEMS_LISTED).map((o) => ({
          kind: o.status === 'waiting' ? 'waiting_order' : 'kept_order',
          id: o.id,
          label: o.placeName,
        })),
        total: open.length,
      };
    },
  });
}

export const qrDock = createQrDock();
export { qrEventConsumer } from './events';
