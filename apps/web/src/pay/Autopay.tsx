import { callServer } from '@flicker/dock-sdk/ui';
import { Button, Dialog, useToast } from '@flicker/ui';
import { useState } from 'react';
import { rupees } from '../base-records/words';
import { Failure, LIST, useSend } from '../base/parts';
import { dayText } from '../setup/data';
import { accountText, PAY_HASH, type Pay } from './data';

/** On the plan page: what is charged by itself, and the way out of it. */
export function Autopay({
  pay: { autopay, next, ways },
  reload,
}: {
  pay: Pay;
  reload: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const { busy, error, send } = useSend();
  const toast = useToast();
  if (autopay === null) return null;
  const rows: [string, string][] = [
    ['Taken from', accountText(autopay)],
    ...(next && !autopay.paused
      ? [['Next payment', `${rupees(next.paise)} on ${dayText(next.on)}`] as [string, string]]
      : []),
    ['Never more than', `${rupees(autopay.maxPaise)} a month`],
  ];
  const note = autopay.paused
    ? 'Your bank has paused autopay, so nothing is taken. Start it again in your UPI or bank app, or pay yourself.'
    : autopay.tooLow
      ? 'Your price is now above the highest amount you approved, so nothing is taken. Approve it again.'
      : undefined;
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-title">Autopay</h3>
      <dl className={LIST}>
        {rows.map(([name, value]) => (
          <div key={name} className="flex min-h-14 items-center justify-between gap-3 px-4 py-2">
            <dt>{name}</dt>
            <dd className="text-right text-title">{value}</dd>
          </div>
        ))}
      </dl>
      {note && <p>{note}</p>}
      <div className="flex flex-wrap gap-3">
        {(ways.card || ways.upi) && (
          <Button
            look="secondary"
            onClick={() =>
              void (window.location.hash = `${PAY_HASH}/${ways.card ? 'card' : 'upi'}`)
            }
          >
            {!ways.card
              ? 'Approve again'
              : autopay.method === 'card'
                ? 'Use another card'
                : 'Use a card'}
          </Button>
        )}
        <Button look="quiet" onClick={() => setAsking(true)}>
          Turn off autopay
        </Button>
      </div>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Turn off autopay?"
        actions={
          <>
            <Button look="secondary" onClick={() => setAsking(false)}>
              Keep it
            </Button>
            <Button
              busy={busy}
              onClick={() =>
                void send(async () => {
                  await callServer('/api/pay/autopay/stop', { method: 'POST', body: {} });
                  setAsking(false);
                  toast('Autopay is off');
                  reload();
                })
              }
            >
              Turn off
            </Button>
          </>
        }
      >
        <p>Your plan goes on. You then pay each month yourself, and we remind you.</p>
        <Failure>{error}</Failure>
      </Dialog>
    </section>
  );
}
