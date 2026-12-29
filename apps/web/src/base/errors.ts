import { ServerError } from '@flicker/dock-sdk/ui';

const MESSAGES: Record<string, string> = {
  OFFLINE: 'No connection. Try again when the internet is back.',
  FORBIDDEN: 'You are not allowed to do this.',
  RATE_LIMITED: 'Too many tries. Wait a few minutes.',
  PIN_INCORRECT: 'Wrong PIN.',
  PIN_LOCKED: 'Too many wrong PINs. Wait a few minutes.',
  PIN_TOO_EASY: 'That PIN is easy to guess. Choose another.',
  LAST_OWNER: 'There must be at least one active owner.',
  OWNER_PIN_REQUIRED: 'Add yourself as an owner with a PIN first, in Staff and roles.',
  CONFLICT: 'This was already used. Close and try again.',
};

export function errorText(error: unknown): string {
  if (error instanceof ServerError) return MESSAGES[error.code] ?? error.message;
  return 'Something went wrong. Try again.';
}
