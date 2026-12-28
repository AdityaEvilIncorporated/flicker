import { AsyncLocalStorage } from 'node:async_hooks';
import type { TenantSession } from '@flicker/db';
import { recordId } from '@flicker/schemas';

/**
 * Tells open screens what changed, never what it says: ids only. The screen then asks for the
 * record itself, so the usual rights apply to what it sees.
 */
export type LiveNotice =
  | { readonly kind: 'record'; readonly dockId: string; readonly recordId: string }
  /** A dock was switched on, off or stopped. */
  | { readonly kind: 'switches' }
  | { readonly kind: 'settings'; readonly dockId: string };

export interface TenantNotice {
  readonly tenantId: string;
  readonly notice: LiveNotice;
}

const collecting = new AsyncLocalStorage<TenantNotice[]>();

/**
 * For a dock: this record changed, so the restaurant's open screens should look again. Works in
 * routes and event handlers, inside a transaction or after it. The notice leaves once the request
 * or the delivery is finished, so a screen never looks before the change is saved.
 */
export function tellScreens(
  session: TenantSession,
  manifest: { readonly id: string },
  changedRecordId: string,
): void {
  collecting.getStore()?.push({
    tenantId: session.tenantId,
    notice: {
      kind: 'record',
      dockId: manifest.id,
      recordId: recordId.parse(changedRecordId).toLowerCase(),
    },
  });
}

/** Runs `work` and passes on what it told screens. If it fails, they are told nothing. */
export async function withNotices<T>(
  work: () => Promise<T>,
  publish: (notices: readonly TenantNotice[]) => void,
): Promise<T> {
  const notices: TenantNotice[] = [];
  const result = await collecting.run(notices, work);
  if (notices.length > 0) publish(notices);
  return result;
}
