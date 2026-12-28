import { z } from 'zod';

export { FEATURES, featuresNeededBy, type Feature } from './features';

/** Every record's id. The device makes it, so a record saved offline keeps the same id for ever. */
export const recordId = z.uuid();

export const tenantStatus = z.enum(['pending', 'active', 'suspended', 'closed']);
export type TenantStatus = z.infer<typeof tenantStatus>;

/** A name people type: trimmed, 1 to 120 characters. The database checks the same limits. */
export const displayName = z.string().trim().min(1).max(120);

/** Has no restaurant field: the server takes that from the session, so sending one is refused. */
export const outletInput = z.strictObject({ id: recordId, name: displayName });
export type OutletInput = z.infer<typeof outletInput>;
