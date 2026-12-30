export type OfflineErrorCode =
  /** This browser is not one of the restaurant's devices, or was never online with this app. */
  | 'NOT_SET_UP'
  /** Nobody has entered a PIN, or the device locked itself. */
  | 'PIN_REQUIRED'
  | 'PIN_INCORRECT'
  | 'PIN_LOCKED'
  /** Too many wrong PINs for this person without the internet. Only a PIN with internet helps. */
  | 'PIN_NEEDS_INTERNET'
  /** This person has not signed in on this device with internet in the last 14 days. */
  | 'NOT_KNOWN_HERE'
  | 'NOT_ALLOWED'
  /** The manager's PIN was entered more than 5 minutes ago. Ask for it again. */
  | 'APPROVAL_EXPIRED'
  | 'FEATURES_EXPIRED'
  | 'DOCK_OFF'
  | 'TOO_LARGE'
  | 'ID_IN_USE'
  /**
   * Another window has set this browser up for a different restaurant. Nothing was saved. Or a code
   * sealed by another restaurant, or by this one with a newer key than this device has.
   */
  | 'NOT_THIS_RESTAURANT'
  /** A code from too long ago, or one of the two clocks is wrong. */
  | 'CODE_TOO_OLD'
  | 'CODE_UNREADABLE'
  /** A manager's PIN is missing for a record taken in by QR. */
  | 'APPROVAL_NEEDED'
  /** The browser has no room, or can no longer open its storage for that reason. Nothing was saved. */
  | 'STORAGE_FULL'
  /** The server could not be reached, or refused. */
  | 'NO_ANSWER';

export class OfflineError extends Error {
  readonly code: OfflineErrorCode;
  readonly retryAfterSeconds?: number;
  constructor(code: OfflineErrorCode, retryAfterSeconds?: number) {
    super(code);
    this.name = 'OfflineError';
    this.code = code;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}
