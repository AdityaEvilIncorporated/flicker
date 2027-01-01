import { pageInput } from '@flicker/dock-sdk';
import { displayName, recordId } from '@flicker/schemas';
import { z } from 'zod';
import { counted, reason } from '../offline-bodies';
export { closeInput, moveInput, openBody } from '../offline-bodies';
const id = recordId.toLowerCase();
export const undoInput = z.strictObject({ approvalId: id.nullable() });
export const reasonInput = z.strictObject({ reason });
export const handoverInput = z.strictObject({
    staffId: id,
    heldPaise: z.int().min(-1_000_000_000_000).max(1_000_000_000_000),
    countedPaise: counted,
    reason: reason.nullable(),
});
export const listInput = pageInput.extend({ show: z.enum(['all', 'unexplained']).default('all') });
export const eventsInput = pageInput;
/** An event can go on past midnight, and for some days. */
const LONGEST_MS = 31 * 86_400_000;
export const eventInput = z
    .strictObject({ name: displayName.max(80), from: z.iso.datetime(), to: z.iso.datetime() })
    .refine(({ from, to }) => {
    const length = Date.parse(to) - Date.parse(from);
    return length > 0 && length <= LONGEST_MS;
}, 'It has to end after it starts, within 31 days');
