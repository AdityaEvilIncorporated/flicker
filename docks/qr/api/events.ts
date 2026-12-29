import { lockSittings } from '@flicker/dock-sdk';
import { tablesCalls } from '@flicker/schemas';
import { defineEventConsumer } from '@flicker/station/events';
import { qrManifest } from '../manifest';
import { uniqueIds } from './common';
import { closeTableSittingRecords, mergeTableSittingRecords } from './places';

export const qrEventConsumer = defineEventConsumer(qrManifest, {
  'tables.sitting.ended': async ({ tx, session, event, callDock }) => {
    const sittingId = event.recordId;
    const answer = await callDock('tables', tablesCalls).readSitting({
      by: { kind: 'sitting', sittingId },
    });
    if (!answer.ok) {
      if (answer.refusal.reason === 'not_found') return;
      throw new Error(`Tables did not answer sitting lookup: ${answer.refusal.reason}`);
    }
    const sitting = answer.value.sitting;
    if (sitting === null) return;

    await lockSittings(
      tx,
      session,
      uniqueIds([sittingId, sitting.sittingId, ...sitting.mergedSittingIds]),
    );
    await closeTableSittingRecords(tx, session, sitting, event.id);
  },

  'tables.sitting.merged': async ({ tx, session, event, callDock }) => {
    const oldSittingId = event.recordId;
    const answer = await callDock('tables', tablesCalls).readSitting({
      by: { kind: 'sitting', sittingId: oldSittingId },
    });
    if (!answer.ok) {
      if (answer.refusal.reason === 'not_found') return;
      throw new Error(`Tables did not answer sitting merge lookup: ${answer.refusal.reason}`);
    }
    const target = answer.value.sitting;
    if (target === null || target.sittingId === oldSittingId) return;

    await lockSittings(
      tx,
      session,
      uniqueIds([oldSittingId, target.sittingId, ...target.mergedSittingIds]),
    );
    await mergeTableSittingRecords(tx, session, oldSittingId, target);
  },
});
