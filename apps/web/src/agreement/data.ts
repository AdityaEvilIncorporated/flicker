import type { Block } from '@flicker/schemas';
import type { LegalDetails } from '@flicker/station/legal/check';
import { rupees } from '../base-records/words';

export const AGREEMENT_PATH = '/api/agreement';
export const AGREEMENT_HASH = '#/settings/agreement';

export const TEXTS = [
  { page: 'terms', name: 'terms of service' },
  { page: 'privacy', name: 'privacy policy' },
  { page: 'refunds', name: 'refund policy' },
] as const;
export type TextPage = (typeof TEXTS)[number]['page'];
/** Which version of each text. Null: none was published. */
export type Versions = Readonly<Record<TextPage, number | null>>;

/** What our team wrote for this restaurant while approving it. */
export interface Deal {
  /** Who agrees for the restaurant. */
  readonly signatory: string;
  readonly notes: string | null;
}
export interface AgreedFeature {
  readonly dock: string;
  readonly name: string;
  readonly kind: 'paid' | 'trial' | 'free';
  readonly trialEndsAt: string | null;
}
interface Terms {
  readonly features: readonly AgreedFeature[];
  readonly monthPaise: number;
  readonly afterTrialsPaise: number;
  /** Paid once. 0: none. */
  readonly setupPaise: number;
  readonly versions: Versions;
}
export interface NewText {
  readonly page: TextPage;
  readonly number: number;
  /** The first day on which it counts: 2027-02-01. */
  readonly startsOn: string;
  readonly what: string;
}
export interface Offer extends Terms {
  /** Sent back with the yes, so that it is to what was on the screen. */
  readonly seen: string;
  readonly seenSetup: string | null;
  readonly seenDeal: string | null;
  readonly seenLegal: string | null;
  /** The part of the setup cost that is paid already. */
  readonly setupPaidPaise: number;
  /** Null: nobody has given them yet. */
  readonly legal: LegalDetails | null;
  readonly deal: Deal | null;
  /** Whether the features or the price are new. If not, only a text is. */
  readonly newPrice: boolean;
  /** What changed in the texts since the last yes, in the words of our team. */
  readonly texts: readonly NewText[];
  /** `setupPaise` is what counts now, not what the last yes was to. */
  readonly was: Pick<Terms, 'features' | 'monthPaise' | 'setupPaise'> | null;
}
export interface Entry extends Terms {
  readonly id: string;
  readonly acceptedAt: string;
  readonly acceptedEmail: string;
  readonly legal: LegalDetails;
  readonly deal: Deal | null;
}
export interface Agreement {
  /** Null: nothing waits for a yes. */
  readonly offer: Offer | null;
  /** Before the first yes, and from the day new texts start, the owner sees nothing else. */
  readonly mustAgree: boolean;
  readonly entries: readonly Entry[];
  readonly signup: { readonly at: string; readonly terms: number; readonly privacy: number } | null;
}
export interface PublishedText {
  readonly number: number;
  readonly publishedAt: string;
  readonly blocks: readonly Block[];
}

/** Whether the setup cost is part of what is new. */
export const newSetup = ({ setupPaise, was }: Offer) => setupPaise !== (was?.setupPaise ?? 0);

/** What the form says of it, or undefined when there is none. */
export function setupText(offer: Offer): string | undefined {
  const { setupPaise, setupPaidPaise } = offer;
  if (setupPaise === 0) return newSetup(offer) ? 'None' : undefined;
  const cost = rupees(setupPaise);
  if (setupPaidPaise >= setupPaise) return `${cost}, paid`;
  if (setupPaidPaise > 0) return `${cost}, of which ${rupees(setupPaidPaise)} is paid`;
  return newSetup(offer) ? cost : `${cost}, as agreed before`;
}

/** "₹5,000 once and ₹1,198 a month". */
export const offerText = (offer: Offer) =>
  `${newSetup(offer) && offer.setupPaise > 0 ? `${rupees(offer.setupPaise)} once and ` : ''}${rupees(offer.monthPaise)} a month`;

/** "terms of service and privacy policy", of the texts that changed. */
export const textNames = ({ texts }: Offer) =>
  TEXTS.filter((t) => texts.some((n) => n.page === t.page))
    .map((t) => t.name)
    .join(' and ');

/** What the owner is asked, in one line. */
export const askTitle = (offer: Offer) =>
  offer.was === null
    ? 'Agree to your features and price'
    : offer.newPrice
      ? 'Agree to your new price'
      : `Agree to the new ${textNames(offer)}`;
export const askNote = (offer: Offer) =>
  offer.newPrice ? offerText(offer) : `From ${day(offer.texts[0]?.startsOn ?? '')}`;

export const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** "30 Dec 2026", in India. */
export const day = (at: string) =>
  new Date(at).toLocaleDateString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
export const dayAndTime = (at: string) =>
  `${day(at)}, ${new Date(at).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
  })}`;

/** Why the owner cannot agree yet, in words, or undefined when they can. */
export const notReady = ({ legal, versions }: Offer): 'legal' | 'texts' | undefined =>
  legal === null
    ? 'legal'
    : versions.terms === null || versions.privacy === null
      ? 'texts'
      : undefined;
