import { Button, Field, Sheet, useToast } from '@flicker/ui';
import { useState } from 'react';
import { Details } from './TicketCard';
import { amount, itemName, open, type Item, type ItemState, type Ticket } from './model';

export interface ItemSheetProps {
  ticket: Ticket;
  item: Item;
  rights: { cook: boolean; takesOrders: boolean; marksStock: boolean };
  busy: boolean;
  /** No connection, or the dock takes no changes. What was typed stays. */
  locked: boolean;
  /** The server answers, and has this item. The rest cannot wait on the device. */
  online: boolean;
  save: (path: string, body: unknown, options?: { once?: string }) => Promise<unknown>;
  /** Works without internet too. */
  move: (to: ItemState) => Promise<unknown>;
  onClose: () => void;
}

const time = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));

/** Everything that can be done to one item. */
export default function ItemSheet({
  ticket,
  item,
  rights,
  busy,
  locked,
  online,
  save,
  move: moveTo,
  onClose,
}: ItemSheetProps) {
  const toast = useToast();
  const [asking, setAsking] = useState<'problem' | 'cancel'>();
  const [text, setText] = useState('');
  const done = (saved: Promise<unknown>, said?: string) =>
    void saved.then((ok) => {
      if (!ok) return;
      if (said) toast(said);
      onClose();
    });
  const move = (to: ItemState) => done(moveTo(to));
  const itemIds = [item.itemId];
  const live = open(item) && !item.held;

  return (
    // The sheet's title can be one long word too.
    <div className="wrap-anywhere">
      <Sheet open onClose={onClose} title={`${itemName(item)}, ${ticket.label}`}>
        <fieldset disabled={locked} className="flex min-w-0 flex-col gap-3">
          <p>
            <span className="block text-title">
              {amount(item)} {itemName(item)}
            </span>
            <Details item={item} />
            {item.dueAt && (
              <span className="block text-body-lg text-on-surface-variant">
                Due at {time(item.dueAt)}
              </span>
            )}
          </p>
          {locked && (
            <p role="alert" className="text-body-lg text-error">
              Nothing can be saved just now.
            </p>
          )}
          {!locked && !online && (
            <p className="text-body-lg text-on-surface-variant">
              {item.local
                ? 'The server does not have this item yet.'
                : 'There is no answer from the server.'}{' '}
              You can say how far it is. The rest needs the internet.
            </p>
          )}
          {item.state === 'served' ? (
            <Button busy={busy} onClick={() => move('ready')}>
              Not served yet: put it back
            </Button>
          ) : asking ? (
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
              <Button
                type="submit"
                look={asking === 'cancel' ? 'danger' : 'primary'}
                busy={busy}
                disabled={!online}
              >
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
                      disabled={busy || !online}
                      onClick={() =>
                        done(
                          save(
                            '/items/more-time',
                            { itemIds, minutes: more },
                            { once: item.dueAt ?? '' },
                          ),
                          `${more} minutes added`,
                        )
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
                  disabled={!online}
                  onClick={() => done(save('/items/problem', { itemIds, problem: null }))}
                >
                  Problem solved
                </Button>
              ) : (
                <Button look="secondary" disabled={!online} onClick={() => setAsking('problem')}>
                  Tell the waiter there is a problem
                </Button>
              )}
              {rights.marksStock && item.menuItemId && (
                <Button
                  look="secondary"
                  busy={busy}
                  disabled={!online}
                  onClick={() =>
                    done(
                      save('/sold-out', {
                        targetId: item.menuItemId,
                        soldOut: true,
                        markedAt: new Date().toISOString(),
                      }),
                      'Marked sold out',
                    )
                  }
                >
                  Sold out for today
                </Button>
              )}
              {ticket.typedHere && rights.takesOrders && (
                <Button look="danger" disabled={!online} onClick={() => setAsking('cancel')}>
                  Cancel this item
                </Button>
              )}
            </>
          )}
        </fieldset>
      </Sheet>
    </div>
  );
}
