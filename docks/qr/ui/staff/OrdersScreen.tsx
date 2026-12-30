import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { OrderList } from './OrderList';
import { OrderView } from './OrderView';

/** `orders` is the list, `orders/<id>` one order, `orders/<id>/edit` changing it. */
export default function OrdersScreen({ canChange, canFinish, rest }: ScreenProps) {
  const [orderId = '', step = ''] = rest.split('/');
  if (orderId === '') return <OrderList canChange={canChange} canFinish={canFinish} />;
  return (
    <OrderView
      key={orderId}
      orderId={orderId}
      editing={step === 'edit'}
      canChange={canChange}
      canFinish={canFinish}
    />
  );
}
