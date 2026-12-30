import { Button } from '@flicker/ui';
import { MessageCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { tablePage, takesWhatsapp } from './data';

/**
 * Our team has turned off ordering in the app. Offers WhatsApp where the restaurant takes orders
 * there, but only for a new meal: one begun here must not be ordered a second time.
 */
export function OffNote({
  code,
  table,
  begun,
  inCart,
  emptyCart,
}: {
  code: string;
  /** What the table is called in the order. */
  table: string | null;
  /** An order sent here is still on its way. */
  begun: boolean;
  /** The note is about the dishes in the cart below it. */
  inCart: boolean;
  emptyCart: () => Promise<{ empty: boolean; problem?: string }>;
}) {
  const [whatsapp, setWhatsapp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    const stop = new AbortController();
    takesWhatsapp(code, stop.signal).then(
      (yes) => !stop.signal.aborted && setWhatsapp(yes),
      () => undefined,
    );
    return () => stop.abort();
  }, [code]);
  const page = whatsapp && !begun && table !== null ? tablePage(code, table) : undefined;

  const leave = async (to: string) => {
    setBusy(true);
    setProblem(undefined);
    const done = await emptyCart();
    if (done.empty) window.location.replace(to);
    setBusy(false);
    setProblem(done.problem);
  };

  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      <p className="text-title">
        {inCart ? 'This cart cannot be sent right now' : 'Ordering here is off right now'}
      </p>
      <p>
        {inCart
          ? page
            ? 'Show it to your waiter, or order on WhatsApp. That empties the table’s cart, so nothing is ordered twice.'
            : 'Show it to your waiter, who can order it for you.'
          : page
            ? 'Order on WhatsApp, or call your waiter.'
            : begun
              ? 'Your order goes on. To add to it, call your waiter.'
              : 'You can still look at the menu. To order, call your waiter.'}
      </p>
      {problem && <p role="alert">{problem}</p>}
      {page && (
        <Button
          block
          busy={busy}
          icon={<MessageCircle aria-hidden className="size-5" />}
          onClick={() => void leave(page)}
        >
          Order on WhatsApp
        </Button>
      )}
    </div>
  );
}
