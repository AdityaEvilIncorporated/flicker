import { z } from 'zod';

/** What is saved about a drawer, for the server and for devices without internet. */

const id = z.uuid().toLowerCase();
/** What is in a drawer: also nothing. */
export const counted = z.int().min(0).max(1_000_000_000_000);
export const paise = z.int().min(1).max(1_000_000_000_000);
export const reason = z.string().trim().min(1).max(120);

/** `paid`: for something small, such as milk. `added`: change brought. `safe`: put away or banked. */
export const MOVE_KINDS = ['paid', 'added', 'safe'] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];

/** The record's own id becomes the shift's. */
export const openBody = z.strictObject({ openingPaise: counted });
export type OpenBody = z.output<typeof openBody>;

const move = { kind: z.enum(MOVE_KINDS), amountPaise: paise, reason };
/** The record's own id becomes the move's. */
export const moveBody = z.strictObject({ shiftId: id, ...move });
export type MoveBody = z.output<typeof moveBody>;
export const moveInput = z.strictObject({ ...move, approvalId: id.nullable() });

const close = {
  countedPaise: counted,
  /** Typed by whoever closes, and only where Payments does not know it. */
  salesPaise: counted.nullable(),
};
export const closeInput = z.strictObject(close);
export const closeBody = z.strictObject({ shiftId: id, ...close });
export type CloseBody = z.output<typeof closeBody>;

/** A manager has to allow it, unless one does it: cash that leaves without a receipt, or a lot. */
export const needsManager = (
  { kind, amountPaise }: Pick<MoveBody, 'kind' | 'amountPaise'>,
  limitRupees: number,
): boolean => kind === 'safe' || (kind === 'paid' && amountPaise > limitRupees * 100);

/** What a move does to the drawer. */
export const inDrawer = ({ kind, amountPaise }: Pick<MoveBody, 'kind' | 'amountPaise'>): number =>
  kind === 'added' ? amountPaise : -amountPaise;
