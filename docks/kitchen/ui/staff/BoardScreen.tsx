import { DockSlot, type ScreenProps } from '@flicker/dock-sdk/ui';
import Board from './Board';
import Done from './Done';
import NewTicket from './NewTicket';
import OrderCourses from './OrderCourses';

/** The board, and the pages under it. */
export default function BoardScreen({ canChange, rest }: ScreenProps) {
  const [page, id] = rest.split('/');
  if (page === 'done') return <Done canChange={canChange} />;
  if (page === 'new') return <NewTicket key={id ?? ''} canChange={canChange} orderId={id} />;
  if (page === 'practice') return <NewTicket canChange={canChange} orderId={undefined} practice />;
  if (page === 'order' && id) return <OrderCourses canChange={canChange} orderId={id} />;
  return (
    <div className="flex flex-col gap-3">
      {/* What other docks have for the cooks, such as problems at a table. */}
      <DockSlot name="kitchen.board" />
      <Board canChange={canChange} />
    </div>
  );
}
