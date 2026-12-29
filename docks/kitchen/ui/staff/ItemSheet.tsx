import { Button, Field, Sheet } from '@flicker/ui';
import { useState } from 'react';
import { Details } from './TicketCard';
import { amount, itemName, open, type Item, type ItemState, type Ticket } from './model';

export interface ItemSheetProps {
  ticket: Ticket;
  item: Item;
  rights: { cook: boolean; takesOrders: boolean; marksStock: boolean };
  busy: boolean;
  save: (path: string, body: unknown, options?: { once?: boolean }) => Promise<boolean>;
  onClose: () => void;
}

/** Everything that can be done to one item. */
export default function ItemSheet({ ticket, item, rights, busy, save, onClose }: ItemSheetProps) {
  const [asking, setAsking] = useState<'problem' | 'cancel'>();
  const [text, setText] = useState('');
  const done = (saved: Promise<boolean>) => void saved.then((ok) => ok && onClose());
  const move = (to: ItemState) =>
    done(save('/items/move', { to, items: [{ itemId: item.itemId, from: item.state }] }));
  const itemIds = [item.itemId];
  const live = open(item) && !item.held;

  return (
    <Sheet open onClose={onClose} title={`${itemName(item)}, ${ticket.label}`}>
      <div className="flex flex-col gap-3">
        <p>
          <span className="block text-title">
            {amount(item)} {itemName(item)}
          </span>
          <Details item={item} />
        </p>
        {asking ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (asking === 'problem')
                done(save('/items/problem', { itemIds, problem: { note: text.trim() || null } }));
              else if (text.trim())
                done(
                  save(`/orders/${ticket.orderId}/cancel`, {
                    lineIds: [item.lineId],
                    reason: text.trim(),
                  }),
                );
            }}
          >
            <Field
              label={asking === 'problem' ? 'What is wrong (optional)' : 'Why is it cancelled'}
              value={text}
              maxLength={asking === 'problem' ? 300 : 80}
              required={asking === 'cancel'}
              onChange={(e) => setText(e.target.value)}
            />
            <Button type="submit" look={asking === 'cancel' ? 'danger' : 'primary'} busy={busy}>
              {asking === 'problem' ? 'Tell the waiter' : 'Cancel item'}
            </Button>
          </form>
        ) : (
          <>
            {live && rights.cook && item.state === 'new' && (
              <Button busy={busy} onClick={() => move('preparing')}>
                Start cooking
              </Button>
            )}
            {live && rights.cook && item.state !== 'ready' && (
              <Button busy={busy} onClick={() => move('ready')}>
                Mark ready
              </Button>
            )}
            {live && (
              <Button look="secondary" busy={busy} onClick={() => move('served')}>
                Mark served
              </Button>
            )}
            {live && rights.cook && item.state !== 'new' && (
              <Button
                look="secondary"
                busy={busy}
                onClick={() => move(item.state === 'ready' ? 'preparing' : 'new')}
              >
                Undo one step
              </Button>
            )}
            {rights.cook && (item.state === 'new' || item.state === 'preparing') && (
              <div className="grid grid-cols-2 gap-2">
                {[5, 10].map((more) => (
                  <Button
                    key={more}
                    look="secondary"
                    disabled={busy}
                    onClick={() =>
                      done(save('/items/more-time', { itemIds, minutes: more }, { once: true }))
                    }
                  >
                    +{more} min
                  </Button>
                ))}
              </div>
            )}
            {item.problem ? (
              <Button
                look="secondary"
                busy={busy}
                onClick={() => done(save('/items/problem', { itemIds, problem: null }))}
              >
                Problem solved
              </Button>
            ) : (
              <Button look="secondary" onClick={() => setAsking('problem')}>
                Tell the waiter there is a problem
              </Button>
            )}
            {rights.marksStock && item.menuItemId && (
              <Button
                look="secondary"
                busy={busy}
                onClick={() =>
                  done(
                    save('/sold-out', {
                      targetId: item.menuItemId,
                      soldOut: true,
                      markedAt: new Date().toISOString(),
                    }),
                  )
                }
              >
                Sold out for today
              </Button>
            )}
            {ticket.typedHere && rights.takesOrders && (
              <Button look="danger" onClick={() => setAsking('cancel')}>
                Cancel this item
              </Button>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
