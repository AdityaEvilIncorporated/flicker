import { useSignedIn } from '@flicker/dock-sdk/ui';
import { useEffect } from 'react';
import { MINE_HREF } from './model';
import { readWish, useWish } from './scanned';

/** Opens the check-in page for whoever scanned the code, or asked for it, before their PIN. */
export default function FollowScan() {
  const wish = useWish();
  const { person } = useSignedIn();
  useEffect(() => {
    if (readWish() && !window.location.hash.startsWith(MINE_HREF)) {
      window.location.hash = MINE_HREF;
    }
  }, [wish, person.key]);
  return null;
}
