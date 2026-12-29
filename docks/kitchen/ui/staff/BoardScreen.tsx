import type { ScreenProps } from '@flicker/dock-sdk/ui';
import Board from './Board';
import Done from './Done';
import NewTicket from './NewTicket';
import OrderCourses from './OrderCourses';

/** The board, and the pages under it. */
export default function BoardScreen({ canChange, rest }: ScreenProps) {
  const [page, id] = rest.split('/');
  if (page === 'done') return <Done canChange={canChange} />;
  if (page === 'new') return <NewTicket key={id ?? ''} canChange={canChange} orderId={id} />;
  if (page === 'order' && id) return <OrderCourses canChange={canChange} orderId={id} />;
  return <Board canChange={canChange} />;
}
