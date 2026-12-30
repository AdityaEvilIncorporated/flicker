import type { LockedProps } from '@flicker/dock-sdk/ui';
import { LockedBoardView } from './Board';

/** Every step is offered. Whoever then enters their PIN needs the right for it, which the server checks. */
const RIGHTS = {
  cook: true,
  takesOrders: false,
  manages: false,
  marksStock: false,
};

export default function LockedBoard(props: LockedProps) {
  return <LockedBoardView rights={RIGHTS} lockedScreen={props} />;
}
