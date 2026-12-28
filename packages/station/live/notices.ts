import { AsyncLocalStorage } from 'node:async_hooks';
import type { TenantSession } from '@flicker/db';
import {
  assertLiveNotice,
  parseLiveId,
  type LiveNotice,
  type RecordLiveNotice,
} from './wire';

export type { LiveNotice, RecordLiveNotice } from './wire';

export interface TenantNotice {
  readonly tenantId: string;
  readonly notice: LiveNotice;
}

export interface VisitNotice {
  readonly tenantId: string;
  readonly visitId: string;
  readonly notice: RecordLiveNotice;
}

export interface EndedVisits {
  readonly tenantId: string;
  readonly visitIds: readonly string[];
}

interface NoticeStore {
  readonly notices: TenantNotice[];
  readonly visitNotices: VisitNotice[];
  readonly endedVisits: EndedVisits[];
}

const collecting = new AsyncLocalStorage<NoticeStore>();

/**
 * For a dock: this record changed, so the restaurant's open screens should look again. Works in
 * routes and event handlers, inside a transaction or after it. The notice leaves once the request
 * or the delivery is finished, so a screen never looks before the change is saved. A request that
 * is refused after this call still sends it: the screen then looks once for nothing.
 */
export function tellScreens(
  session: TenantSession,
  manifest: { readonly id: string },
  changedRecordId: string,
): void {
  const notice = assertLiveNotice({
    kind: 'record',
    dockId: manifest.id,
    recordId: changedRecordId,
  });
  collecting.getStore()?.notices.push({ tenantId: session.tenantId, notice });
}

/**
 * For a dock: this record changed for one specific diner visit. Only that visit's open phone hears
 * it — never another visit, another table, or another restaurant.
 */
export function tellVisit(
  visit: { readonly tenantId: string; readonly visitId: string },
  manifest: { readonly id: string },
  changedRecordId: string,
): void {
  tellVisits(visit, manifest, changedRecordId, [visit.visitId]);
}

/**
 * For a dock: this record changed for these specific diner visits (for example, phones sharing one
 * table cart). Each phone still receives the notice only on its own visit-bound stream.
 */
export function tellVisits(
  session: TenantSession,
  manifest: { readonly id: string },
  changedRecordId: string,
  visitIds: readonly string[],
): void {
  const notice = assertLiveNotice({
    kind: 'record',
    dockId: manifest.id,
    recordId: changedRecordId,
  }) as RecordLiveNotice;
  const uniqueIds = [...new Set(visitIds.map(parseLiveId))];
  const store = collecting.getStore();
  if (store === undefined) return;
  for (const visitId of uniqueIds) {
    store.visitNotices.push({ tenantId: session.tenantId, visitId, notice });
  }
}

/**
 * Marks visits ended during this request or delivery so their live connections are rechecked and
 * closed as soon as the work finishes.
 */
export function tellVisitsEnded(session: TenantSession, visitIds: readonly string[]): void {
  if (visitIds.length === 0) return;
  const uniqueIds = [...new Set(visitIds.map(parseLiveId))];
  collecting.getStore()?.endedVisits.push({ tenantId: session.tenantId, visitIds: uniqueIds });
}

export interface WithNoticesExtras {
  readonly publishVisit?: (notices: readonly VisitNotice[]) => void;
  readonly visitsEnded?: (ended: readonly EndedVisits[]) => void;
}

/**
 * Runs `work` and passes on what it told screens and visits. If it throws, they are told nothing.
 * An event delivery that fails throws. A request does not: its error has become an answer by then.
 */
export async function withNotices<T>(
  work: () => Promise<T>,
  publish: (notices: readonly TenantNotice[]) => void,
  extras?: WithNoticesExtras,
): Promise<T> {
  const store: NoticeStore = { notices: [], visitNotices: [], endedVisits: [] };
  const result = await collecting.run(store, work);
  if (store.endedVisits.length > 0) extras?.visitsEnded?.(store.endedVisits);
  if (store.notices.length > 0) publish(store.notices);
  if (store.visitNotices.length > 0) extras?.publishVisit?.(store.visitNotices);
  return result;
}
