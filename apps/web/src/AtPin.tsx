import { Contain, lazyOnce, type AtPinProps } from '@flicker/dock-sdk/ui';
import { Suspense } from 'react';
import { dockUis } from './docks';

/** What docks have to say on a locked device, such as slips that wait. Nobody is signed in. */
export function AtPin(props: AtPinProps) {
  return dockUis.map(({ id, atPin }) => {
    if (!atPin) return null;
    const Line = lazyOnce<AtPinProps>(atPin);
    return (
      <Contain key={id} fallback={null}>
        <Suspense fallback={null}>
          <Line {...props} />
        </Suspense>
      </Contain>
    );
  });
}
