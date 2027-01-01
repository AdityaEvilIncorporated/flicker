/** Plain words for why the server saved nothing. */
export const REASONS: Readonly<Record<string, string>> = {
  already_done: 'Somebody has taken care of this message already.',
  id_used: 'Something changed. Go back and try again.',
  no_consent: 'This guest does not want messages.',
  not_connected: 'WhatsApp is not connected yet, so messages cannot go by themselves.',
  not_due: 'This message is not due any more.',
  quiet_hours: 'It is outside the hours for messages. Try again later.',
};
