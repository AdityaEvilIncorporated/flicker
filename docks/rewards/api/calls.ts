import { answerCalls } from '@flicker/dock-sdk';
import { rewardsCalls } from '@flicker/schemas';
import { memberOfPick, takePick } from './offers';
import { spendPoints } from './points';
import { groupIdOf, lock, lockMember, openUses, Refused, type Act } from './store';
import { addUse, endUse, visitFor } from './visits';

/** What the dock that makes the bill may ask. Billing waits for the answer, so it is never asked back. */
export const rewardsOffer = (now: () => Date) =>
  answerCalls(rewardsCalls)({
    useOffer: {
      staff: 'bills.issue',
      async answer(
        { tx, session, caller },
        { pickId, billId, replaces, orderIds, subtotalPaise, discount },
      ) {
        const person = caller.kind === 'staff' ? caller.principal : undefined;
        const act: Act = {
          tx,
          session,
          at: now(),
          staffId: person?.kind === 'staff' ? person.staffId : null,
          deviceId: person?.kind === 'staff' ? person.device.id : null,
        };
        const no = (reason: 'offer_changed' | 'offer_ended') =>
          ({ ok: false, refusal: { reason } }) as const;
        const groupId = groupIdOf(billId, replaces);
        try {
          await lock(act, `bill:${groupId}`);
          const found = await memberOfPick(act, pickId);
          if (found === undefined) return no('offer_changed');
          const member = found === null ? null : await lockMember(act, { memberId: found.id });
          // Deleted since it was chosen.
          if (member === undefined) return no('offer_ended');
          for (const use of await openUses(act, { groupIds: [groupId] })) await endUse(act, use);
          const pick = await takePick(act, pickId, member, { subtotalPaise, orderIds }, groupId);
          if (pick.discountKind !== discount.type || pick.discountValue !== discount.value) {
            return no('offer_changed');
          }
          // The points of the bill itself come later, when it is there and paid.
          const visit = member === null ? null : await visitFor(act, member, groupId);
          await addUse(act, pick, {
            memberId: member?.id ?? null,
            visitId: visit?.id ?? null,
            billId,
            groupId,
          });
          if (member !== null && pick.points !== null) {
            await spendPoints(act, member, pick.id, pick.points);
          }
          return { ok: true, value: { name: pick.name } };
        } catch (err) {
          if (!(err instanceof Refused)) throw err;
          return no(err.refusal.reason === 'offer_changed' ? 'offer_changed' : 'offer_ended');
        }
      },
    },
  });
