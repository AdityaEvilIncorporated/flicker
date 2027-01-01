import { useServer, type PartProps } from '@flicker/dock-sdk/ui';
import { DELIVERY_PATH, deliveryHref, stageText, type Whole } from './model';

/** On the page of an order that is delivered: where it is, and the way to its address. */
export default function OrderPart({ context: { orderId, channel } }: PartProps) {
  return orderId === undefined || channel !== 'delivery' ? null : <Way orderId={orderId} />;
}

function Way({ orderId }: { orderId: string }) {
  const { data } = useServer<Whole>(`${DELIVERY_PATH}/deliveries/${orderId}`, { live: true });
  if (!data) return null;
  const needsAddress = data.address === null && data.app === null && data.stage !== 'cancelled';
  return (
    <a
      href={deliveryHref(orderId)}
      className="panel flex min-h-14 items-center justify-between gap-3 px-4 py-2"
    >
      <span className="text-label-lg">{stageText(data)}</span>
      <span className="text-primary">{needsAddress ? 'Add the address' : 'Delivery'}</span>
    </a>
  );
}
