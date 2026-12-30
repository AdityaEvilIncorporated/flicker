import type { Device } from '@flicker/dock-sdk/ui';
import { flags } from '../base/flags';
import { offline } from './client';

/** The device as docks see it, for one signed-in person. */
export const deviceFor = (staffId: string): Device => ({
  async save(kind, body, id, approval) {
    await offline.save(kind, body, { id, as: staffId, ...(approval ? { approval } : {}) });
  },
  people: () => offline.people(),
  approve: (input) => offline.approve(input),
  records: () => offline.records(),
  keep: (name, value, askedAt) => offline.saveView(staffId, name, value, askedAt),
  kept: (name) => offline.readView(staffId, name),
  change: (name, change) => offline.changeCopy(name, change),
  // Fetched when first asked for: it reads the records with their schemas.
  forKitchen: async () => (await (await import('../base-records/kinds')).loadRecords()).forKitchen,
  time: () => offline.time(),
  // While the server takes this browser for someone else, nothing may go out as them.
  online: () => offline.status().online && !flags.unheard(),
  attention: () => offline.status().attention,
  subscribe(listener) {
    const stops = [offline.subscribe(listener), flags.subscribe(listener)];
    return () => stops.forEach((stop) => stop());
  },
  watchRecords: (listener) => offline.watchRecords(listener),
});
