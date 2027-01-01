import { createHash } from 'node:crypto';
import type { Database, TenantSession } from '@flicker/db';
import { dayInWords } from '@flicker/dock-sdk/counter/words';
import { codesForPlaces } from '@flicker/station/public';
import { readGuestCard, type GuestCard } from '../guest-card';
import { findCard, newestRules } from '../store';
import type { Wallet } from './google';
import { paperOf } from './picture';

/** Waits before a change is sent, and before each new try. The first lets the change be saved. */
const WAITS_MS = [1_500, 10_000, 60_000, 5 * 60_000];
const MOST_REWARDS = 3;

/**
 * Guests' cards in Google Wallet. A pass has the restaurant's name, the card's colours, the stamps and the
 * rewards that are ready, and nothing about the person.
 */
export interface WalletPasses {
  /** Whether guests of this restaurant are offered it. */
  offeredBy(tenantId: string): boolean;
  /** The page where a guest adds their card. Undefined when the card opens for nobody. */
  add(
    dataDb: Database,
    session: TenantSession,
    about: { readonly code: string; readonly restaurant: string },
  ): Promise<string | undefined>;
  /**
   * Call after anything changed on a card. It is sent a moment later, and a few times again when Google
   * does not answer. A restart forgets it: then the next change brings the pass up to date.
   */
  changed(session: TenantSession, cardId: string): void;
  /** The database for `changed`, once the server has it. */
  connect(dataDb: Database): void;
}

export const noPasses: WalletPasses = {
  offeredBy: () => false,
  add: async () => undefined,
  changed: () => undefined,
  connect: () => undefined,
};

interface Where {
  /** Of the pictures, in the diner app. */
  readonly pictures: string;
  readonly page: string;
}

/** What one guest's pass shows. */
export function passOf(card: GuestCard, { pictures, page }: Where) {
  const { stampsNeeded: needed, theme } = card;
  const stamps = Math.min(card.stamps, needed);
  const ready = card.rewards
    .slice(0, MOST_REWARDS)
    .map((r) => (r.lastDay === null ? r.words : `${r.words}, by ${dayInWords(r.lastDay)}`));
  const more = card.rewards.length - ready.length;
  return {
    state: 'ACTIVE',
    loyaltyPoints: { label: 'Stamps', balance: { string: `${stamps}/${needed}` } },
    heroImage: {
      sourceUri: { uri: `${pictures}/${theme}-${needed}-${stamps}.png` },
      contentDescription: {
        defaultValue: { language: 'en', value: `${stamps} of ${needed} stamps` },
      },
    },
    barcode: { type: 'QR_CODE', value: page },
    textModulesData: [
      ...(ready.length > 0
        ? [
            {
              id: 'ready',
              header: 'Ready for you',
              body: [...ready, ...(more > 0 ? [`and ${more} more`] : [])].join('\n'),
            },
          ]
        : []),
      { id: 'reward', header: 'For a full card', body: card.reward },
    ],
    linksModuleData: { uris: [{ id: 'card', uri: page, description: 'Open your card' }] },
  };
}

const looksOf = (theme: GuestCard['theme'], pictures: string) => ({
  // Google wants it with every change.
  reviewStatus: 'UNDER_REVIEW',
  hexBackgroundColor: paperOf(theme),
  programLogo: { sourceUri: { uri: `${pictures}/logo-${theme}.png` } },
});

export function createWalletPasses({
  wallet,
  mayUse = () => true,
  now = () => new Date(),
  waitsMs = WAITS_MS,
  onProblem = () => undefined,
}: {
  readonly wallet: Wallet;
  readonly mayUse?: (tenantId: string) => boolean;
  readonly now?: () => Date;
  readonly waitsMs?: readonly number[];
  /** A change that was given up. */
  readonly onProblem?: () => void;
}): WalletPasses {
  // Google sees every id, also of a card that nobody added. So neither says which restaurant it is or opens
  // the card. They can never be changed: a pass is found by its id.
  const hidden = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);
  const classOf = (tenantId: string) => `${wallet.issuerId}.r${hidden(tenantId)}`;
  const objectOf = (code: string) => `${wallet.issuerId}.c${hidden(code)}`;
  const whereOf = (place: string, code: string): Where => ({
    pictures: `${wallet.origin}/api/public/${place}/docks/punch-card/wallet`,
    page: `${wallet.origin}/#/d/punch-card/card/${place}/${code}`,
  });
  /** The looks sent last, so that they are not sent with every stamp. */
  const sentLooks = new Map<string, string>();

  const read = (
    dataDb: Database,
    session: TenantSession,
    by: { code: string } | { cardId: string },
  ) =>
    dataDb.withTenant(session, async (tx) => {
      const found = await findCard(tx, session, by);
      if (found === undefined) return undefined;
      const [place] = await codesForPlaces(tx, session, [session.tenantId]);
      const rules = await newestRules(tx, session);
      if (place === undefined || rules === undefined) return undefined;
      const card = await readGuestCard(tx, session, { code: found.code }, now());
      return { code: found.code, card, where: whereOf(place.code, found.code) };
    });

  let db: Database | undefined;
  const waiting = new Map<string, NodeJS.Timeout>();
  const sending = new Set<string>();

  async function send(session: TenantSession, cardId: string): Promise<void> {
    const found = db && (await read(db, session, { cardId }));
    if (found === undefined) return;
    const { card, where } = found;
    // The customer was deleted.
    const content = card === undefined ? { state: 'INACTIVE' } : passOf(card, where);
    const isThere = await wallet.change('loyaltyObject', objectOf(found.code), content);
    if (!isThere || card === undefined) return;
    const [id, looks] = [classOf(session.tenantId), looksOf(card.theme, where.pictures)];
    if (sentLooks.get(id) === JSON.stringify(looks)) return;
    await wallet.change('loyaltyClass', id, looks);
    sentLooks.set(id, JSON.stringify(looks));
  }

  function plan(session: TenantSession, cardId: string, tries: number): void {
    const wait = waitsMs[tries];
    if (wait === undefined) {
      onProblem();
      return;
    }
    clearTimeout(waiting.get(cardId));
    const timer = setTimeout(() => {
      waiting.delete(cardId);
      // One after the other, or an older answer could arrive last.
      if (sending.has(cardId)) {
        plan(session, cardId, tries);
        return;
      }
      sending.add(cardId);
      send(session, cardId)
        .catch(() => {
          // A newer change is waiting already, and brings everything.
          if (!waiting.has(cardId)) plan(session, cardId, tries + 1);
        })
        .finally(() => sending.delete(cardId));
    }, wait);
    timer.unref();
    waiting.set(cardId, timer);
  }

  return {
    offeredBy: mayUse,
    connect: (dataDb) => {
      db = dataDb;
    },
    changed(session, cardId) {
      if (mayUse(session.tenantId)) plan(session, cardId, 0);
    },
    async add(dataDb, session, { code, restaurant }) {
      const found = await read(dataDb, session, { code });
      if (found?.card === undefined) return undefined;
      const { card, where } = found;
      const [classId, objectId] = [classOf(session.tenantId), objectOf(code)];
      const looks = looksOf(card.theme, where.pictures);
      await wallet.put('loyaltyClass', classId, {
        ...looks,
        issuerName: restaurant,
        programName: 'Punch card',
        multipleDevicesAndHoldersAllowedStatus: 'MULTIPLE_HOLDERS',
      });
      sentLooks.set(classId, JSON.stringify(looks));
      await wallet.put('loyaltyObject', objectId, { classId, ...passOf(card, where) });
      return wallet.link(objectId, classId);
    },
  };
}
