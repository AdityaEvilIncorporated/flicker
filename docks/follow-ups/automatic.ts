import type { MessageKind } from './db/schema';
import { dayText, type SentGift } from './gift';

/**
 * What the server sends by itself. WhatsApp approves each text beforehand, so a restaurant cannot
 * change these words. A changed text needs a new name here, and then a new approval.
 * Shared by the server and the screens. Nothing here may import either.
 */
export interface AutomaticText {
  /** As WhatsApp knows it. */
  readonly name: string;
  /** `{{1}}` is the guest and `{{2}}` the restaurant. With a gift: the gift, its code, its last day. */
  readonly words: string;
  /** On the button that opens the guest's own page. */
  readonly button: string;
  /** For a guest without a name. WhatsApp refuses an empty one. */
  readonly nobody: string;
}
/** The same message with a gift in it has a text of its own. An offer always has one. */
export const TEXT_KEYS = [
  ...['birthday', 'thank_you', 'win_back'],
  ...['birthday_gift', 'thank_you_gift', 'win_back_gift', 'offer'],
] as const;
export type TextKey = (typeof TEXT_KEYS)[number];
export const textFor = (kind: MessageKind, hasGift: boolean): TextKey =>
  kind === 'offer' ? kind : hasGift ? `${kind}_gift` : kind;
/** What WhatsApp asks for one such message in India, before tax (docs/WHATSAPP.md). */
export const MESSAGE_PAISE = 86;

export const AUTOMATIC_LANGUAGE = 'en';
export const AUTOMATIC_FOOTER = 'Tap Stop messages to end these.';
/** On the other button, in every message. */
export const STOP_BUTTON = 'Stop messages';

const GIFT = '{{3}}. Show the code {{4}} by {{5}}. It works once.';

export const AUTOMATIC_TEXTS: Readonly<Record<TextKey, AutomaticText>> = {
  thank_you: {
    name: 'followup_thank_you_v1',
    words:
      'Hi {{1}}, thank you for coming to {{2}}. We hope you enjoyed your visit. Tap below to tell us how it was.',
    button: 'Tell us how it was',
    nobody: 'there',
  },
  win_back: {
    name: 'followup_win_back_v1',
    words:
      'Hi {{1}}, it has been a while since your last visit to {{2}}. We would be happy to see you again soon.',
    button: 'Open your page',
    nobody: 'there',
  },
  birthday: {
    name: 'followup_birthday_v1',
    words:
      'Happy birthday, {{1}}! Best wishes from everyone at {{2}}. We hope you have a lovely day.',
    button: 'Open your page',
    nobody: 'dear guest',
  },
  thank_you_gift: {
    name: 'followup_thank_you_gift_v1',
    words: `Hi {{1}}, thank you for coming to {{2}}. We have something for your next visit: ${GIFT}`,
    button: 'Tell us how it was',
    nobody: 'there',
  },
  win_back_gift: {
    name: 'followup_win_back_gift_v1',
    words: `Hi {{1}}, it has been a while since your last visit to {{2}}. We have something for your next one: ${GIFT}`,
    button: 'Open your page',
    nobody: 'there',
  },
  birthday_gift: {
    name: 'followup_birthday_gift_v1',
    words: `Happy birthday, {{1}}! {{2}} has a present for you: ${GIFT}`,
    button: 'Open your page',
    nobody: 'dear guest',
  },
  offer: {
    name: 'followup_offer_v1',
    words: `Hi {{1}}, {{2}} has an offer for you: ${GIFT}`,
    button: 'Open your page',
    nobody: 'there',
  },
};

/** WhatsApp refuses line breaks, tabs and long gaps in what is filled in. */
export const filledIn = (text: string, most: number): string =>
  text
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
    .slice(0, most)
    .trim();

/** What goes in the places of a text, in their order. */
export function fillsFor(
  kind: MessageKind,
  about: {
    readonly name: string | null;
    readonly restaurant: string;
    readonly gift: SentGift | null;
  },
): string[] {
  const { nobody } = AUTOMATIC_TEXTS[textFor(kind, about.gift !== null)];
  return [
    filledIn(about.name ?? '', 60) || nobody,
    filledIn(about.restaurant, 100),
    ...(about.gift === null
      ? []
      : [filledIn(about.gift.words, 200), about.gift.code, dayText(about.gift.lastDay)]),
  ];
}
/** The whole text, as the guest reads it. */
export const automaticMessage = (
  kind: MessageKind,
  about: Parameters<typeof fillsFor>[1],
): string =>
  fillsFor(kind, about).reduce(
    (text, fill, i) => text.replace(`{{${i + 1}}}`, () => fill),
    AUTOMATIC_TEXTS[textFor(kind, about.gift !== null)].words,
  );

/** What the guest's phone fills in when they ask for messages. They send it themselves. */
export const startText = (restaurant: string, code: string): string =>
  `Hi! I would like to get messages from ${filledIn(restaurant, 100)} here. Code: ${code}`;
/** The code of the restaurant's page in such a text, also when somebody changed the words. */
export function startCodeIn(body: string): string | undefined {
  return /\bcode\W{0,3}([0-9a-hjkmnp-tv-z]{16})\b/i.exec(body)?.[1]?.toLowerCase();
}
