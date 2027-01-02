import type { Kind } from './db/schema';

/**
 * What the server sends by itself. WhatsApp approves each text beforehand, so a restaurant cannot
 * change these words. A changed text needs a new name here, and then a new approval.
 * Shared by the server and the screens. Nothing here may import either.
 */
export interface AutomaticText {
  /** As WhatsApp knows it. */
  readonly name: string;
  /** `{{1}}` is the guest and `{{2}}` the restaurant. */
  readonly words: string;
  /** On the button that opens the guest's own page. */
  readonly button: string;
  /** For a guest without a name. WhatsApp refuses an empty one. */
  readonly nobody: string;
}
export const AUTOMATIC_LANGUAGE = 'en';
export const AUTOMATIC_FOOTER = 'Tap Stop messages to end these.';
/** On the other button, in every message. */
export const STOP_BUTTON = 'Stop messages';

export const AUTOMATIC_TEXTS: Readonly<Record<Kind, AutomaticText>> = {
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
};

/** WhatsApp refuses line breaks, tabs and long gaps in what is filled in. */
export const filledIn = (text: string, most: number): string =>
  text
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
    .slice(0, most)
    .trim();

export function automaticMessage(kind: Kind, name: string | null, restaurant: string): string {
  const text = AUTOMATIC_TEXTS[kind];
  const guest = filledIn(name ?? '', 60) || text.nobody;
  return text.words.replace('{{1}}', () => guest).replace('{{2}}', () => filledIn(restaurant, 100));
}

/** What the guest's phone fills in when they ask for messages. They send it themselves. */
export const startText = (restaurant: string, code: string): string =>
  `Hi! I would like to get messages from ${filledIn(restaurant, 100)} here. Code: ${code}`;
/** The code of the restaurant's page in such a text, also when somebody changed the words. */
export function startCodeIn(body: string): string | undefined {
  return /\bcode\W{0,3}([0-9a-hjkmnp-tv-z]{16})\b/i.exec(body)?.[1]?.toLowerCase();
}
