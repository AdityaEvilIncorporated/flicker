import type { Device } from '@flicker/dock-sdk/ui';
import { offline } from './client';

/** The device as docks see it, for one signed-in person. */
export const deviceFor = (staffId: string): Device => ({
  async save(kind, body, id) {
    await offline.save(kind, body, { id, as: staffId });
  },
  records: () => offline.records(),
  keep: (name, value, askedAt) => offline.saveView(staffId, name, value, askedAt),
  kept: (name) => offline.readView(staffId, name),
  change: (name, change) => offline.changeCopy(name, change),
  time: () => offline.time(),
  online: () => offline.status().online,
  attention: () => offline.status().attention,
  subscribe: (listener) => offline.subscribe(listener),
  watchRecords: (listener) => offline.watchRecords(listener),
});
