import { useOnline, useServer, type PartProps } from '@flicker/dock-sdk/ui';
import { Hint } from '@flicker/dock-sdk/counter';
import { Button, Sheet } from '@flicker/ui';
import { useState } from 'react';
import { Choose, FindGuest, type Person } from './Choose';
import { PATH } from './model';

/** On a bill that is being made: takes an offer or points off it. */
export default function BillOffer({ context, canChange, onPick }: PartProps) {
  const online = useOnline();
  const { data } = useServer<{ toUse: boolean }>(`${PATH}/ready`);
  const [open, setOpen] = useState(false);
  const [finding, setFinding] = useState(false);
  const [guest, setGuest] = useState<Person>();
  const subtotalPaise = Number(context['subtotalPaise']);
  if (!canChange || !data?.toUse || !onPick || !(subtotalPaise > 0)) return null;
  if (context['hide'] === 'yes') return null;
  const close = () => {
    setOpen(false);
    setFinding(false);
  };
  return (
    <>
      <Button look="secondary" disabled={!online} onClick={() => setOpen(true)}>
        {online ? 'Offer or points' : 'Offer or points: needs the internet'}
      </Button>
      <Sheet open={open} onClose={close} title={finding ? 'Which guest?' : 'Offer or points'}>
        {finding ? (
          <>
            <FindGuest
              onGuest={(person) => {
                setGuest(person);
                setFinding(false);
              }}
            />
            <Button look="quiet" onClick={() => setFinding(false)}>
              Back to the offers
            </Button>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              {guest ? (
                <p className="min-w-0 truncate text-label-lg">{guest.name}</p>
              ) : (
                <Hint>To use points, choose the guest.</Hint>
              )}
              <Button className="shrink-0" look="secondary" onClick={() => setFinding(true)}>
                {guest ? 'Change' : 'Choose guest'}
              </Button>
            </div>
            {open && (
              <Choose
                bill={{
                  subtotalPaise,
                  orderIds: (context['orderIds'] ?? '').split(',').filter(Boolean),
                  correctsBillId: context['correctsBillId'] || null,
                }}
                customerId={guest?.customerId ?? null}
                onPick={({ amountPaise, ...pick }) => {
                  void amountPaise;
                  onPick(pick);
                  close();
                }}
              />
            )}
            <Hint>One offer for each bill.</Hint>
          </>
        )}
      </Sheet>
    </>
  );
}
