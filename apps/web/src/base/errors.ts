import { ServerError } from '@flicker/dock-sdk/ui';

const MESSAGES: Record<string, string> = {
  OFFLINE: 'No connection. Try again when the internet is back.',
  FORBIDDEN: 'You are not allowed to do this.',
  PIN_INCORRECT: 'Wrong PIN.',
  PIN_LOCKED: 'Too many wrong PINs. Wait a few minutes.',
  PIN_TOO_EASY: 'That PIN is easy to guess. Choose another.',
  LAST_OWNER: 'There must be at least one active owner.',
  OWNER_PIN_REQUIRED: 'Add yourself as an owner with a PIN first, in Staff and roles.',
  CONFLICT: 'This was already used. Close and try again.',
};

/** Says when to try again, if the server did. */
export function tooManyTries({ retryAfterSeconds }: ServerError): string {
  if (retryAfterSeconds === undefined) return 'Too many tries. Wait a few minutes.';
  const minutes = Math.ceil(retryAfterSeconds / 60);
  return `Too many tries. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}

export function errorText(error: unknown): string {
  if (error instanceof ServerError && error.code === 'RATE_LIMITED') return tooManyTries(error);
  if (error instanceof ServerError) return MESSAGES[error.code] ?? error.message;
  return 'Something went wrong. Try again.';
}
