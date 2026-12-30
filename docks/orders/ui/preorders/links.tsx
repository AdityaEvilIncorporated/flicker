/** The addresses customers are given: an order's status, and the pickup screen. */
import { callServer } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading, QrDisplay, Sheet, useToast } from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import { ORDERS_PATH } from '../staff/model';

/**
 * The diner app's address, from the staff app's own. Live, the two are `app.` and `order.` of one
 * name. On a developer's computer they are two ports.
 */
export function dinerAddress(staff: { protocol: string; hostname: string }): string {
  return staff.hostname.startsWith('app.')
    ? `${staff.protocol}//order.${staff.hostname.slice(4)}`
    : staff.hostname.includes('flicker-app')
      ? `${staff.protocol}//${staff.hostname.replace('flicker-app', 'flicker-order')}`
      : `${staff.protocol}//${staff.hostname}:5174`;
}

function LinkSheet({
  orderId,
  title,
  words,
  onClose,
}: {
  /** Null for the pickup screen. */
  orderId: string | null;
  title: string;
  words: string;
  onClose: () => void;
}) {
  const [link, setLink] = useState<string>();
  const [failed, setFailed] = useState(false);
  const toast = useToast();
  const load = useCallback(() => {
    setFailed(false);
    callServer<{ code: string; status: string | null }>(`${ORDERS_PATH}/links`, {
      method: 'POST',
      body: { orderId },
    })
      .then(({ code, status }) => {
        const at = status === null ? `pickup/${code}` : `view/${code}/${status}`;
        setLink(`${dinerAddress(window.location)}/#/d/orders/${at}`);
      })
      .catch(() => setFailed(true));
  }, [orderId]);
  useEffect(load, [load]);

  return (
    <Sheet open onClose={onClose} title={title}>
      {failed ? (
        <ErrorState
          title="Could not make the address"
          action={<Button onClick={load}>Try again</Button>}
        >
          This needs a connection.
        </ErrorState>
      ) : !link ? (
        <Loading />
      ) : (
        <>
          <p>{words}</p>
          <QrDisplay value={link} label={title} />
          <a
            href={link}
            target="_blank"
            rel="noreferrer"
            className="min-h-touch break-all py-2 text-primary"
          >
            {link}
          </a>
          <Button
            look="secondary"
            onClick={() =>
              void navigator.clipboard?.writeText(link).then(() => toast('Address copied'))
            }
          >
            Copy the address
          </Button>
        </>
      )}
    </Sheet>
  );
}

/** A button that shows the customer the code for their order's page. */
export function StatusLink({ orderId }: { orderId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button look="quiet" onClick={() => setOpen(true)}>
        Show status code to customer
      </Button>
      {open && (
        <LinkSheet
          orderId={orderId}
          title="Order status"
          words="The customer scans this to see when the order is ready."
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function PickupLink() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button look="quiet" onClick={() => setOpen(true)}>
        Pickup screen for a TV
      </Button>
      {open && (
        <LinkSheet
          orderId={null}
          title="Pickup screen"
          words="Open this address on the TV by the counter. It needs no sign-in and shows token numbers only."
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
