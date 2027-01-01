import type { control } from '@flicker/db';
import { FEATURES, featuresNeededBy } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { z } from 'zod';
import type { Member } from './access';

/** ₹10 lakh a month. Only there to catch a slip of the finger. */
export const MAX_PRICE_PAISE = 100_000_000;
const DAY_MS = 24 * 60 * 60_000;

export const paise = z.int().min(0).max(MAX_PRICE_PAISE);
export const dockId = z.enum(FEATURES.map((f) => f.dockId) as [string, ...string[]]);

/** One feature as the admin wants it. What is left out of the plan is removed. */
const planLine = z.discriminatedUnion('kind', [
  z.strictObject({ dockId, kind: z.literal('paid'), pricePaise: paise }),
  z.strictObject({ dockId, kind: z.literal('free') }),
  z.strictObject({
    dockId,
    kind: z.literal('trial'),
    /** From the day the trial ends, if the owner goes on. */
    pricePaise: paise,
    /** Counted from now. Left out, a running trial keeps its end. */
    days: z.int().min(1).max(365).optional(),
  }),
]);
export type PlanLine = z.infer<typeof planLine>;

export const plan = z.strictObject({
  lines: z
    .array(planLine)
    .max(FEATURES.length)
    .refine((lines) => new Set(lines.map((l) => l.dockId)).size === lines.length),
  /** The newest price row on the admin's screen, so nobody overwrites what they have not seen. */
  seen: z.uuid().nullable(),
  /** The setup cost, with the newest row of it on the screen. Left out, it stays as it is. */
  setup: z.strictObject({ pricePaise: paise, seen: z.uuid().nullable() }).optional(),
});
export type Plan = z.infer<typeof plan>;

/** Whether this person may set this setup cost. The same limits as for the price of a feature. */
export function checkSetup(options: {
  readonly member: Member;
  /** An open request is being approved. */
  readonly isNew: boolean;
  readonly nowPaise: number;
  readonly paidPaise: number;
  readonly wantedPaise: number;
  readonly list: { readonly pricePaise: number; readonly floorPaise: number } | undefined;
}): void {
  const { member, isNew, nowPaise, paidPaise, wantedPaise, list } = options;
  if (!isNew && wantedPaise === nowPaise) return;
  // Charged once: what was paid stays, and nothing is added to it afterwards.
  if (paidPaise > 0 && (wantedPaise < paidPaise || wantedPaise > nowPaise)) {
    throw new AppError('SETUP_PAID');
  }
  if (member.level === 'superadmin') return;
  const listed = list?.pricePaise ?? 0;
  const allowed = member.mayChangePrices
    ? wantedPaise === listed || wantedPaise >= (list?.floorPaise ?? Infinity)
    : isNew && wantedPaise === listed;
  if (!allowed) throw new AppError('PRICE_NOT_ALLOWED');
}

export interface CurrentLine {
  readonly id: string;
  readonly dockId: string;
  readonly kind: control.PriceKind;
  readonly pricePaise: number;
  readonly trialEndsAt: Date | null;
}

export interface ListPrice {
  readonly dockId: string;
  /** Both null: no starting price, and only a superadmin sets one for a restaurant. */
  readonly pricePaise: number | null;
  readonly floorPaise: number | null;
  readonly release: control.Release;
}

export interface NewLine {
  readonly dockId: string;
  readonly kind: control.PriceKind;
  readonly pricePaise: number;
  readonly trialEndsAt: Date | null;
}

export interface Totals {
  /** What the restaurant pays each month now. */
  readonly nowPaise: number;
  /** The same once every trial has ended and is kept. */
  readonly afterTrialsPaise: number;
}

export function totals(lines: readonly NewLine[]): Totals {
  const sum = (kinds: readonly control.PriceKind[]) =>
    lines.filter((l) => kinds.includes(l.kind)).reduce((t, l) => t + l.pricePaise, 0);
  return { nowPaise: sum(['paid']), afterTrialsPaise: sum(['paid', 'trial']) };
}

/** Works out the new price rows, and refuses what this person may not give. */
export function planChanges(options: {
  readonly member: Member;
  readonly current: readonly CurrentLine[];
  /** Every feature that ever had a trial here. */
  readonly triedBefore: ReadonlySet<string>;
  readonly list: ReadonlyMap<string, ListPrice>;
  readonly lines: readonly PlanLine[];
  readonly nowMs: number;
}): NewLine[] {
  const { member, list, lines, nowMs, triedBefore } = options;
  const isSuperadmin = member.level === 'superadmin';
  const current = new Map(
    options.current.filter((l) => l.kind !== 'removed').map((l) => [l.dockId, l]),
  );
  const wanted = new Set(lines.map((l) => l.dockId));
  for (const line of lines) {
    if (!featuresNeededBy(line.dockId).every((id) => wanted.has(id))) {
      throw new AppError('VALIDATION_FAILED');
    }
  }

  const changes: NewLine[] = [];
  for (const line of lines) {
    const before = current.get(line.dockId);
    const pricePaise = line.kind === 'free' ? 0 : line.pricePaise;
    const newTrial = line.kind === 'trial' && (line.days !== undefined || before?.kind !== 'trial');
    if (before?.kind === line.kind && before.pricePaise === pricePaise && !newTrial) continue;

    // For nothing is said with Free, so that a price nobody typed is never taken for one.
    const samePrice =
      before !== undefined && before.kind !== 'free' && before.pricePaise === pricePaise;
    if (line.kind !== 'free' && pricePaise === 0 && !samePrice) {
      throw new AppError('VALIDATION_FAILED');
    }
    const listed = list.get(line.dockId);
    if (before === undefined) {
      const release = listed?.release ?? 'soon';
      if (release === 'soon') throw new AppError('VALIDATION_FAILED');
      if (release === 'beta' && !isSuperadmin) throw new AppError('FORBIDDEN');
    }
    if (!isSuperadmin) {
      // The list price is the set one only for a feature being added. After that it is the agreed
      // one, and how the feature is given is part of what was agreed.
      const allowed = member.mayChangePrices
        ? samePrice || pricePaise >= (listed?.floorPaise ?? Infinity)
        : before === undefined
          ? line.kind !== 'free' && pricePaise === listed?.pricePaise
          : samePrice && before.kind === line.kind;
      if (!allowed) throw new AppError('PRICE_NOT_ALLOWED');
    }
    let trialEndsAt: Date | null = null;
    if (line.kind === 'trial') {
      if (newTrial) {
        if (line.days === undefined) throw new AppError('VALIDATION_FAILED');
        // One trial for each feature. Another one would get around the limit on its length.
        if (!isSuperadmin && (line.days > member.trialDaysMax || triedBefore.has(line.dockId))) {
          throw new AppError('TRIAL_NOT_ALLOWED');
        }
        trialEndsAt = new Date(nowMs + line.days * DAY_MS);
      } else {
        trialEndsAt = before?.trialEndsAt ?? null;
      }
    }
    changes.push({ dockId: line.dockId, kind: line.kind, pricePaise, trialEndsAt });
  }

  for (const id of current.keys()) {
    if (wanted.has(id)) continue;
    if (!isSuperadmin && !member.mayChangePrices) throw new AppError('PRICE_NOT_ALLOWED');
    changes.push({ dockId: id, kind: 'removed', pricePaise: 0, trialEndsAt: null });
  }
  return changes;
}
