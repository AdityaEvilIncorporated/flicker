import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { ClosePage } from './ClosePage';
import { PAGE } from './common';
import { Drawer } from './Drawer';
import { Past } from './Past';
import { ShiftPage } from './ShiftPage';

/** The drawer at this counter, closing it, one shift, or the closed ones: what follows says which. */
export default function ShiftScreen({ canChange, canFinish, rest }: ScreenProps) {
  const [page = ''] = rest.split('/');
  return (
    <div className={PAGE}>
      {page === '' ? (
        <Drawer canChange={canChange} canFinish={canFinish} />
      ) : page === 'past' ? (
        <Past />
      ) : page === 'close' && canFinish ? (
        <ClosePage />
      ) : (
        <ShiftPage key={page} shiftId={page} canFinish={canFinish} />
      )}
    </div>
  );
}
