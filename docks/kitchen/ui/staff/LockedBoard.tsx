import type { LockedProps } from '@flicker/dock-sdk/ui';
import { BoardView } from './Board';

/** Every step is offered. Whoever then enters their PIN needs the right for it, which the server checks. */
const RIGHTS = {
  known: true,
  error: undefined,
  reload: () => undefined,
  cook: true,
  takesOrders: false,
  manages: false,
  marksStock: false,
};

export default function LockedBoard(props: LockedProps) {
  return <BoardView canChange canFinish rights={RIGHTS} place={props.place} lockedScreen={props} />;
}
