import { DockSlot, type ScreenProps } from '@flicker/dock-sdk/ui';
import Board from './Board';
import Done from './Done';
import NewTicket from './NewTicket';
import OrderCourses from './OrderCourses';

/** The board, and the pages under it. */
export default function BoardScreen({ canChange, canFinish, rest }: ScreenProps) {
  const [page, id] = rest.split('/');
  if (page === 'done') return <Done canFinish={canFinish} />;
  if (page === 'new') return <NewTicket key={id ?? ''} canChange={canChange} orderId={id} />;
  if (page === 'practice') return <NewTicket canChange={canChange} orderId={undefined} practice />;
  if (page === 'order' && id)
    return <OrderCourses canChange={canChange} canFinish={canFinish} orderId={id} />;
  return (
    <div className="flex flex-col gap-3">
      {/* What other docks have for the cooks, such as problems at a table. */}
      <DockSlot name="kitchen.board" />
      <Board canChange={canChange} canFinish={canFinish} />
    </div>
  );
}
