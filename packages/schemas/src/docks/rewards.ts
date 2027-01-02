import { z } from 'zod';
import { change, finishing, read, readWhenOn, refusal, type Callable } from './call';
import { amountPaise, id, ids, name } from './common';
import { guestVisit } from './visits';

/** What Rewards (D16) does for the dock that makes the bill. */

/**
 * What Rewards' part on the page of a new bill hands to that page, once staff chose an offer there.
 * The page shows it, and sends `pickId` back with the bill. Nothing in it says who the guest is.
 */
export const pickedOffer = z.strictObject({
  pickId: id,
  name,
  type: z.enum(['percent', 'amount']),
  /** Whole percent, or paise. */
  value: z.int().min(1),
  /** What the food came to when it was chosen. At another sum it has to be chosen again. */
  subtotalPaise: amountPaise,
});
export type PickedOffer = z.infer<typeof pickedOffer>;

export const rewardsCalls = {
  /**
   * Puts a chosen offer on a bill that is being made, in the transaction that saves it. Rewards checks
   * again that the offer still holds and that the bill takes off exactly what was chosen. If the bill
   * is not saved after all, the offer is not used.
   */
  useOffer: change(
    ['staff'],
    {
      pickId: id,
      billId: id,
      /** The bills that this one corrects, the newest first. What they used is free again. */
      replaces: ids,
      orderIds: ids,
      subtotalPaise: amountPaise,
      discount: z.strictObject({ type: z.enum(['percent', 'amount']), value: z.int().min(1) }),
    },
    z.strictObject({
      /** What the bill calls it. */
      name,
    }),
    [
      /** It is not what was chosen, or was chosen long ago. Choose again. */
      refusal('offer_changed'),
      /** Ended, switched off, used up, or the guest has too few points by now. */
      refusal('offer_ended'),
    ],
  ),

  /** Whether gifts can be made now: `not_available` when this dock is off. */
  canGive: readWhenOn(['staff', 'event'], z.strictObject({}), z.strictObject({}), []),

  /**
   * A gift for one guest, with a new code that works once. Ask for it in the transaction that tells
   * the guest. It comes off a bill like a coupon, and only the code's guest can have it.
   */
  giveGift: change(
    ['staff', 'event'],
    {
      customerId: id,
      /** What the bill calls it. */
      name: name.refine((text) => text.length <= 60),
      discount: z.union([
        z.strictObject({ type: z.literal('percent'), value: z.int().min(1).max(100) }),
        z.strictObject({ type: z.literal('amount'), value: amountPaise.min(1) }),
      ]),
      /** A percentage takes off at most this. */
      mostPaise: amountPaise.min(1).nullable(),
      minSpendPaise: amountPaise.min(1).nullable(),
      /** That day is in it. */
      lastDay: z.iso.date(),
    },
    z.strictObject({ code: z.string().regex(/^[A-Z0-9]{6,20}$/) }),
    [
      /** The customer is deleted. */
      refusal('not_found'),
    ],
  ),

  /**
   * The guest was never told after all, so nobody can use the code. One that is on a bill stays
   * there. An unknown code is no mistake.
   */
  endGift: finishing(
    change(
      ['staff', 'event'],
      { code: z.string().regex(/^[A-Z0-9]{6,20}$/) },
      z.strictObject({}),
      [],
    ),
  ),

  /** Whose visit it is. For a dock that received an event, which holds only the visit's id. */
  readVisit: read(['event'], z.strictObject({ visitId: id }), guestVisit, [refusal('not_found')]),
};
export type RewardsCalls = Callable<typeof rewardsCalls>;

/** The record is the visit. Sent when a guest is noted for a bill, and when that no longer counts. */
export const rewardsEvents = ['rewards.visit.changed'] as const;
