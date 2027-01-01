import { callServer } from '@flicker/dock-sdk/ui';

interface Restaurant {
  readonly status: string;
  readonly state: string;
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

/** Whether this browser's owner has asked and our team has not decided yet. */
export async function isWaiting(): Promise<boolean> {
  try {
    const { restaurant } = await callServer<{ restaurant: Restaurant | null }>('/api/signup', {
      quiet: true,
    });
    return restaurant?.state === 'new' || restaurant?.state === 'question';
  } catch {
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
