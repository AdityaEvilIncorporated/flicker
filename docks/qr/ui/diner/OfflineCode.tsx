import { requestCodes } from '@flicker/station/qr';
import { Button, QrDisplay } from '@flicker/ui';
import { WifiOff } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { REQUEST_KIND, type AskedOrder } from '../../offline-bodies';
import { chosenItems } from './offline-cart';
import { money, type Cart } from './data';

const SHOW_MS = 600;

/** One id for the same dishes, so that two waiters who scan them make one order. */
const ids = new Map<string, string>();
function idOf(content: string): string {
  const id = ids.get(content) ?? crypto.randomUUID();
  ids.set(content, id);
  return id;
}

/** The cart as a code, for a waiter to scan when this phone has no internet. */
export function OfflineCode({
  code,
  visitId,
  placeName,
  cart,
  note,
  weak,
  onCart,
}: {
  code: string;
  visitId: string;
  placeName: string | null;
  cart: Cart;
  note: string;
  weak: boolean;
  onCart: () => void;
}) {
  const content = useMemo(() => {
    const body: AskedOrder = { code, visitId, note: note.trim() || null, items: chosenItems(cart) };
    return JSON.stringify(body);
  }, [code, visitId, note, cart]);
  const [made, setMade] = useState<{ content: string; codes: readonly string[] }>();
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState(0);

  useEffect(() => {
    let gone = false;
    requestCodes({ id: idOf(content), kind: REQUEST_KIND, body: JSON.parse(content) }).then(
      (codes) => !gone && setMade({ content, codes }),
      () => !gone && setFailed(true),
    );
    return () => void (gone = true);
  }, [content]);

  const codes = made?.content === content ? made.codes : undefined;
  const count = codes?.length ?? 0;
  useEffect(() => {
    if (count < 2) return undefined;
    const timer = setInterval(() => setAt((n) => n + 1), SHOW_MS);
    return () => clearInterval(timer);
  }, [count]);

  if (failed) {
    return (
      <p role="alert" className="text-error">
        This order is too long for a code. Please tell your waiter.
      </p>
    );
  }
  const n = cart.items.length;
  const part = count > 0 ? at % count : 0;
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col gap-3">
      <p className="flex items-center justify-center gap-2 rounded-md bg-secondary-container p-2 text-label-lg text-on-secondary-container">
        <WifiOff aria-hidden className="size-5 shrink-0" />
        {weak ? 'Weak Wi-Fi' : 'The internet is back'} · Show this QR to your waiter
      </p>
      <div className="flex flex-col gap-2 rounded-md border border-outline-variant bg-surface-bright p-4 text-center">
        {codes && (
          <QrDisplay
            value={codes[part] ?? ''}
            label="Your order, for your waiter"
            {...(count > 1 ? { part: { at: part + 1, of: count } } : {})}
          />
        )}
        <p className="break-words text-title">
          {placeName && `${placeName} · `}
          {n === 1 ? '1 dish' : `${n} dishes`} · {money(cart.totalPaise)}
        </p>
        <p>Your waiter scans this to take the order. Wait until they have checked it with you.</p>
      </div>
      <Button block look="secondary" onClick={onCart}>
        {weak ? 'Change the order' : 'Send from here instead'}
      </Button>
    </div>
  );
}
