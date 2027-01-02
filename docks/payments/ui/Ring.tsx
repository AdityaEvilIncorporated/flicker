import { useRing, useServer } from '@flicker/dock-sdk/ui';
import { PAYMENTS_PATH, type Claim } from './model';
import { useRingsHere } from './ringing';

/** Sounds while a guest waits for somebody to look whether their money came. Shows nothing. */
export default function Ring() {
  return useRingsHere() ? null : <Listen />;
}

function Listen() {
  const { data } = useServer<{ claims: Claim[] }>(`${PAYMENTS_PATH}/claims`, {
    ...{ live: true, liveEveryMs: 5_000 },
  });
  useRing((data?.claims ?? []).map((claim) => claim.id));
  return null;
}
