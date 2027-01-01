import type { Hono } from 'hono';
import { mountDeviceCodes } from '../devices/codes';
import { mountDevices } from '../devices/routes';
import type { StationEnv } from '../src/app';
import { createAccess, type Access, type StaffServiceOptions } from './access';
import { mountApprovals } from './approvals';
import { mountStaff } from './routes';

export interface StaffService extends Pick<
  Access,
  | 'requireStaff'
  | 'resolveTenantSession'
  | 'identifyDevice'
  | 'requireLockedScreen'
  | 'requireLockedDevice'
> {
  mount(app: Hono<StationEnv>): void;
}

const MIN_SECRET_LENGTH = 32;

/** Staff, their PINs and rights, and the shared devices they use. */
export function createStaffService(options: StaffServiceOptions): StaffService {
  if (options.secret.trim().length < MIN_SECRET_LENGTH) {
    throw new Error('Staff secret must be at least 32 characters');
  }
  const access = createAccess(options);
  return {
    requireStaff: access.requireStaff,
    resolveTenantSession: access.resolveTenantSession,
    identifyDevice: access.identifyDevice,
    requireLockedScreen: access.requireLockedScreen,
    requireLockedDevice: access.requireLockedDevice,
    mount(app) {
      mountStaff(app, access);
      mountDevices(app, access);
      mountDeviceCodes(app, access);
      mountApprovals(app, access);
    },
  };
}
