/**
 * Each step has an address, `#signup/details` for one, so the browser's back button and the arrow
 * do the same. Moving between them never asks the server for anything.
 */
export type AccountStep = 'code' | 'authenticator' | 'admin';
export type AskStep = 'kind' | 'features' | 'details' | 'legal';
/** The first step, the account, has the plain address. */
export type Step = '' | AccountStep | AskStep;

const ASK: readonly string[] = ['kind', 'features', 'details', 'legal'];
const ACCOUNT: readonly string[] = ['code', 'authenticator', 'admin'];
export const isAsk = (step: Step): step is AskStep => ASK.includes(step);

export function stepOf(hash: string): Step {
  const step = hash.slice('#signup/'.length);
  return ASK.includes(step) || ACCOUNT.includes(step) ? (step as Step) : '';
}

const address = (step: Step) => (step ? `#signup/${step}` : '#signup');
function changed() {
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  window.scrollTo(0, 0);
}

export function go(step: Step): void {
  // The step before this one is known to be the one behind it.
  window.history.pushState({ afterStep: true }, '', address(step));
  changed();
}

/** In place of a step that is used up, such as a code that was accepted. */
export function goInstead(step: Step): void {
  const { afterStep, ...state } = (window.history.state ?? {}) as { afterStep?: boolean };
  window.history.replaceState(
    step && afterStep ? { ...state, afterStep } : state,
    '',
    address(step),
  );
  changed();
}

export function goBack(to: Step): void {
  const state = window.history.state as { afterStep?: boolean } | null;
  if (state?.afterStep) window.history.back();
  else goInstead(to);
}

const KEY = 'flicker.signup';

/** What was typed, kept in this tab until the request is sent or the owner signs out. */
export function kept<T>(part: 'account' | 'request'): Partial<T> {
  try {
    return JSON.parse(window.sessionStorage.getItem(`${KEY}.${part}`) ?? '{}') as Partial<T>;
  } catch {
    return {};
  }
}
export function keep(part: 'account' | 'request', value: object | undefined): void {
  try {
    if (value) window.sessionStorage.setItem(`${KEY}.${part}`, JSON.stringify(value));
    else window.sessionStorage.removeItem(`${KEY}.${part}`);
  } catch {
    // A browser that keeps nothing loses it with a reload, and only then.
  }
}
