/** Plain words for why the server saved nothing. */
export const REASONS: Readonly<Record<string, string>> = {
  already_done: 'Somebody has taken care of this message already.',
  chat_closed: 'WhatsApp takes an answer only for a day after the guest wrote.',
  id_used: 'Something changed. Go back and try again.',
  many_answers: 'That is a lot of answers. Wait until the guest writes again.',
  more_guests: 'More guests would get it by now. Look at the number, then send it.',
  no_consent: 'This guest does not want messages.',
  no_gifts: 'Rewards is off, so a gift cannot be given now.',
  no_guests: 'Nobody would get it now.',
  not_approved: 'WhatsApp has not approved these words yet.',
  not_connected: 'WhatsApp is not connected yet, so messages cannot go by themselves.',
  not_due: 'This message is not due any more.',
  over_limit: 'That is more than the messages that are left this month.',
  quiet_hours: 'It is outside the hours for messages. Try again later.',
};
