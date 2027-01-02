/** What a phone saw last of a card. */
export interface Seen {
  readonly stamps: number;
  readonly rewards: number;
}

export interface News {
  /** The stamps that lay on the card already. The others land now. */
  readonly from: number;
  /** A reward came that the phone had not seen. */
  readonly won: boolean;
  /** The stamps on the card that became the reward, before the last ones. Only when a card was filled. */
  readonly filledFrom?: number;
}

/**
 * What to show moving. A full card starts again at once, so a filled one is known by a new reward
 * together with fewer stamps. A birthday treat is a reward too, and fills nothing.
 */
export function newsOf(before: Seen | undefined, now: Seen, needed: number): News {
  // The first look at a card: all its stamps land.
  if (before === undefined) return { from: 0, won: false };
  const won = now.rewards > before.rewards;
  if (won && now.stamps < before.stamps)
    return { from: 0, won, filledFrom: Math.min(before.stamps, needed - 1) };
  return { from: Math.min(before.stamps, now.stamps), won };
}
