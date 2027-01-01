import { z } from 'zod';
import { read, refusal, type Callable } from './call';
import { id } from './common';
import { guestVisit } from './visits';

/** What the punch card (D15) tells other docks. */
export const punchCardCalls = {
  /** Whose stamp it is. For a dock that received an event, which holds only the stamp's id. */
  readStamp: read(['event'], z.strictObject({ stampId: id }), guestVisit, [refusal('not_found')]),
};
export type PunchCardCalls = Callable<typeof punchCardCalls>;

/** The record is the stamp. Sent when it is given, and when it is taken back. */
export const punchCardEvents = ['punch-card.stamp.changed'] as const;
