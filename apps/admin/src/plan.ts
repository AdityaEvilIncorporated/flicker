import { FEATURES, featuresNeededBy } from '@flicker/schemas';
import type { Kind, Line, ListPrice, Me, SetupListPrice } from './types';
import { plainRupees, readPrice } from './words';

/** One feature in the form. Text stays as typed until it is sent. */
export type Choice = {
  chosen: boolean;
  kind: Kind;
  price: string;
  /** Length of a new trial. Empty keeps a running one as it is. */
  days: string;
};
export type Choices = Record<string, Choice>;

type Known = {
  lines: readonly Pick<Line, 'dockId' | 'kind' | 'pricePaise'>[];
  list: readonly ListPrice[];
  asked: readonly string[];
};

const isSuperadmin = (me: Me) => me.level === 'superadmin';

/** Whether this person may add the feature, by its release. */
export function mayAdd(me: Me, listed: ListPrice | undefined): boolean {
  if (listed === undefined || listed.release === 'soon') return false;
  return listed.release === 'live' || isSuperadmin(me);
}

/** Empty without a starting price: then it has to be typed in. */
export const startPrice = (paise: number | null | undefined): string =>
  paise == null ? '' : plainRupees(paise);

/** The form as it opens: what the restaurant has, or what it asked for at the starting prices. */
export function startChoices(me: Me, { lines, list, asked }: Known): Choices {
  const choices: Choices = {};
  for (const { dockId } of FEATURES) {
    const line = lines.find((l) => l.dockId === dockId);
    const listed = list.find((l) => l.dockId === dockId);
    choices[dockId] = {
      chosen: line !== undefined || (asked.includes(dockId) && mayAdd(me, listed)),
      kind: line?.kind ?? 'paid',
      price: startPrice(
        line !== undefined && line.kind !== 'free' ? line.pricePaise : listed?.pricePaise,
      ),
      days: '',
    };
  }
  // QR ordering is no use without Menu, so asking for one asks for both.
  for (const { dockId } of FEATURES) {
    if (choices[dockId]?.chosen) Object.assign(choices, choose(choices, dockId, true));
  }
  return choices;
}

/** Ticks or unticks a feature, together with what it needs or what needs it (D-013). */
export function choose(choices: Choices, dockId: string, chosen: boolean): Choices {
  const next = { ...choices };
  const set = (id: string) => {
    const old = next[id];
    if (old !== undefined) next[id] = { ...old, chosen };
  };
  set(dockId);
  if (chosen) featuresNeededBy(dockId).forEach(set);
  else FEATURES.filter((f) => f.needs?.includes(dockId)).forEach((f) => set(f.dockId));
  return next;
}

export type SentLine =
  | { dockId: string; kind: 'paid'; pricePaise: number }
  | { dockId: string; kind: 'free' }
  | { dockId: string; kind: 'trial'; pricePaise: number; days?: number };

export type Checked = {
  lines: SentLine[];
  /** What is wrong, by feature. */
  errors: Record<string, string>;
  /** Features whose price nobody has typed yet. */
  missing: string[];
  nowPaise: number;
  afterTrialsPaise: number;
};

/** Reads the form. The server checks the same limits again. */
export function checkChoices(me: Me, choices: Choices, { lines, list }: Known): Checked {
  const checked: Checked = {
    lines: [],
    errors: {},
    missing: [],
    nowPaise: 0,
    afterTrialsPaise: 0,
  };
  for (const { dockId } of FEATURES) {
    const choice = choices[dockId];
    if (!choice?.chosen) continue;
    if (choice.kind === 'free') {
      checked.lines.push({ dockId, kind: 'free' });
      continue;
    }
    const before = lines.find((l) => l.dockId === dockId);
    const listed = list.find((l) => l.dockId === dockId);
    if (choice.price.trim() === '') {
      if (!isSuperadmin(me) && listed?.floorPaise == null) {
        checked.errors[dockId] = 'Only a superadmin sets this price';
      } else checked.missing.push(dockId);
      continue;
    }
    const pricePaise = readPrice(choice.price);
    if (pricePaise === null) {
      checked.errors[dockId] = 'Enter a price in rupees';
      continue;
    }
    const agreed =
      before !== undefined && before.kind !== 'free' && before.pricePaise === pricePaise;
    if (pricePaise === 0 && !agreed) {
      checked.errors[dockId] = 'Choose Free to give it for nothing';
      continue;
    }
    if (!isSuperadmin(me) && !agreed) {
      const floor = listed?.floorPaise ?? null;
      if (floor === null || pricePaise < floor) {
        checked.errors[dockId] =
          floor === null ? 'Only a superadmin sets this price' : `Not below ₹${plainRupees(floor)}`;
        continue;
      }
    }
    checked.afterTrialsPaise += pricePaise;
    if (choice.kind === 'paid') {
      checked.nowPaise += pricePaise;
      checked.lines.push({ dockId, kind: 'paid', pricePaise });
      continue;
    }
    if (choice.days === '' && before?.kind === 'trial') {
      checked.lines.push({ dockId, kind: 'trial', pricePaise });
      continue;
    }
    const days = /^\d{1,3}$/.test(choice.days) ? Number(choice.days) : 0;
    const most = isSuperadmin(me) ? 365 : me.trialDaysMax;
    if (days < 1 || days > most) checked.errors[dockId] = `Enter 1 to ${most} days`;
    else checked.lines.push({ dockId, kind: 'trial', pricePaise, days });
  }
  return checked;
}

/** Reads the setup cost. The server checks the same limits again. */
export function checkSetup(
  me: Me,
  typed: string,
  now: { pricePaise: number; paidPaise: number },
  list: SetupListPrice,
): { pricePaise: number | null; error?: string } {
  const pricePaise = readPrice(typed);
  if (pricePaise === null) return { pricePaise, error: 'Enter a price in rupees' };
  if (pricePaise === now.pricePaise) return { pricePaise };
  if (now.paidPaise > 0) {
    if (pricePaise > now.pricePaise) return { pricePaise, error: 'Paid already, so not higher' };
    if (pricePaise < now.paidPaise) {
      return { pricePaise, error: `₹${plainRupees(now.paidPaise)} is paid already` };
    }
  }
  if (me.level !== 'superadmin' && pricePaise !== (list?.pricePaise ?? 0)) {
    if (list === null) return { pricePaise, error: 'Only a superadmin sets this price' };
    if (pricePaise < list.floorPaise) {
      return { pricePaise, error: `Not below ₹${plainRupees(list.floorPaise)}` };
    }
  }
  return { pricePaise };
}

/** Whether saving would change anything. */
export function isChanged(lines: Known['lines'], sent: readonly SentLine[]): boolean {
  if (lines.length !== sent.length) return true;
  return sent.some((s) => {
    const old = lines.find((l) => l.dockId === s.dockId);
    if (old === undefined || old.kind !== s.kind) return true;
    return s.kind !== 'free' && (old.pricePaise !== s.pricePaise || ('days' in s && !!s.days));
  });
}
