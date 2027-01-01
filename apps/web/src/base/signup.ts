import { callServer } from '@flicker/dock-sdk/ui';
import { flags } from './flags';
import { isCode } from './sign-in';

interface Restaurant {
  readonly status: string;
}

/**
 * Whether this owner, just signed in by email, still has something to do in `#signup`: nothing
 * asked yet, a request waiting or with a question, or a newly approved restaurant to set up.
 * False where there is no signup to go to, which includes every shared device.
 */
export async function hasNoRestaurantYet(active: number): Promise<boolean> {
  if (active > 0) return false;
  try {
    await callServer<{ restaurant: Restaurant | null }>('/api/signup', { quiet: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether this browser is signed in by an owner whose request was not opened as a restaurant yet.
 * Asks only where a request was seen before, so that a plain visit puts no question.
 */
export async function hasRequest(): Promise<boolean> {
  if (!flags.requested()) return false;
  try {
    const { restaurant } = await callServer<{ restaurant: Restaurant | null }>('/api/signup', {
      quiet: true,
    });
    return restaurant !== null;
  } catch (error) {
    if (isCode(error, 'UNAUTHORIZED')) flags.setRequested(false);
    return false;
  }
}

/** Approved but never set up: it has no outlet yet, and opening setup makes the first. */
export async function needsSetup(): Promise<boolean> {
  try {
    // Asked first, because it refuses on a shared device, where the next question must not be put.
    await callServer('/api/signup', { quiet: true });
    const { outlets } = await callServer<{ outlets: unknown[] }>('/api/outlets', { quiet: true });
    return outlets.length === 0;
  } catch {
    return false;
  }
}

export const goToSignup = () => {
  window.location.hash = '#signup';
};
