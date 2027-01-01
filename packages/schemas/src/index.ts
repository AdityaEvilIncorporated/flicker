import { z } from 'zod';
import { displayName, recordId } from './base';

export * from './base';
export * from './customers';
export { FEATURES, featuresNeededBy, type Feature } from './features';
export { firstRelease, whyItWaits, type Release } from './releases';

export const tenantStatus = z.enum(['pending', 'active', 'suspended', 'closed']);
export type TenantStatus = z.infer<typeof tenantStatus>;

/** Has no restaurant field: the server takes that from the session, so sending one is refused. */
export const outletInput = z.strictObject({ id: recordId, name: displayName });
export type OutletInput = z.infer<typeof outletInput>;

export * from './docks';
export * from './site';
export * from './typed';
