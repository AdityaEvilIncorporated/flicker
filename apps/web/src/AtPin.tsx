import { Contain, lazyOnce } from '@flicker/dock-sdk/ui';
import { Suspense } from 'react';
import { dockUis } from './docks';

/** What docks have to say on a locked device, such as slips that wait. Nobody is signed in. */
export function AtPin() {
  return dockUis.map(({ id, atPin }) => {
    if (!atPin) return null;
    const Line = lazyOnce<object>(atPin);
    return (
      <Contain key={id} fallback={null}>
        <Suspense fallback={null}>
          <Line />
        </Suspense>
      </Contain>
    );
  });
}
