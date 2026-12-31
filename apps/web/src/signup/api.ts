import { tooManyTries } from '../base/errors';
import type { LegalDetails } from '@flicker/station/legal/check';
import { callServer, ServerError, type CallOptions } from '@flicker/dock-sdk/ui';

export interface Kind {
  readonly id: string;
  readonly name: string;
  readonly hint: string;
  readonly docks: readonly string[];
}
export interface Feature {
  readonly dockId: string;
  readonly name: string;
  readonly needs: readonly string[];
  /** A month. Null: not on sale yet. */
  readonly pricePaise: number | null;
}
export interface Restaurant {
  readonly id: string;
  readonly name: string;
  readonly city: string | null;
  readonly state: 'new' | 'question' | 'approved' | 'declined';
  readonly status: 'pending' | 'active' | 'suspended' | 'closed';
  readonly dockIds: readonly string[];
  readonly question: string | null;
  readonly answer: string | null;
  readonly declineReason: string | null;
  /** Null for a request from before these were asked. */
  readonly legal: LegalDetails | null;
}
export interface Signup {
  readonly email: string;
  readonly restaurant: Restaurant | null;
  readonly kinds: readonly Kind[];
  readonly features: readonly Feature[];
  readonly canAskAgain: boolean;
  readonly termsVersion: string | null;
  readonly privacyVersion: string | null;
}
export interface SetupStep {
  readonly dockId: string;
  readonly name: string;
  readonly questions: readonly {
    readonly key: string;
    readonly prompt: string;
    readonly type: 'boolean' | 'string' | 'number';
    readonly value: boolean | string | number;
    /** False: the value is what it starts with. */
    readonly answered: boolean;
    readonly choices?: readonly { readonly value: string; readonly label: string }[];
  }[];
}

/** This page shows its own sign-in, so the rest of the app is not told about a refusal. */
export const call = <T>(path: string, options: Omit<CallOptions, 'quiet'> = {}) =>
  callServer<T>(`/api/${path}`, { ...options, quiet: true, signInStep: true });

const WORDS: Record<string, string> = {
  OFFLINE: 'No connection. Try again.',
  VALIDATION_FAILED: 'Something is missing or not right. Check what you entered.',
  CONFLICT: 'You already have a request waiting.',
  CHANGED_MEANWHILE: 'This changed in the meantime. Load the page again.',
  ANSWERED: 'Your request was answered. Try again.',
  FORBIDDEN: 'This sign-in cannot do that.',
  SERVICE_UNAVAILABLE: 'Temporarily unavailable. Try again later.',
};
export const wordsFor = (error: unknown) =>
  (error instanceof ServerError &&
    (error.code === 'RATE_LIMITED' ? tooManyTries(error) : WORDS[error.code])) ||
  'Something went wrong. Try again.';

export const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
