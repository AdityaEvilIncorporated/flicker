import { Button, Dialog, Toggle, useToast } from '@flicker/ui';
import { useState } from 'react';
import { useChange, useLoad, wordsFor } from '../api';
import { BackLink, Facts, Panel, Ready } from '../parts';
import type { OnlinePayments } from '../types';
import { dayAndTime } from '../words';

/** How restaurants may pay us. For a superadmin. */
export function Ways() {
  const page = useLoad<OnlinePayments>('pay');
  const { busy, run } = useChange();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <BackLink to="">Home</BackLink>
      <Ready from={page}>
        {({ mode, lastMessageAt, settings }) => {
          const save = (change: Partial<typeof settings>) =>
            run('pay/settings', { ...settings, ...change }).then(
              () => {
                setAsking(false);
                toast('Saved');
                page.reload();
              },
              (error: unknown) => toast(wordsFor(error), { failed: true }),
            );
          return (
            <div className="flex flex-col gap-4">
              <Panel>
                <Facts
                  items={[
                    [
                      'Payment service',
                      mode === null
                        ? 'Not connected'
                        : mode === 'test'
                          ? 'Test mode, no real money'
                          : settings.realCharges
                            ? 'Real money'
                            : 'Connected, real charges are off',
                    ],
                    [
                      'Last message from it',
                      lastMessageAt ? dayAndTime(lastMessageAt) : 'None yet',
                    ],
                  ]}
                />
              </Panel>
              <Panel title="Ways to pay">
                <Toggle
                  label="Autopay by card"
                  hint="Only after one real monthly charge has gone through as a test"
                  disabled={busy}
                  checked={settings.cardAutopay}
                  onChange={(cardAutopay) => void save({ cardAutopay })}
                />
                <Toggle
                  label="Autopay by UPI"
                  hint="Only after autopay by card works"
                  disabled={busy}
                  checked={settings.upiAutopay}
                  onChange={(upiAutopay) => void save({ upiAutopay })}
                />
                <Toggle
                  label="Single payments"
                  hint="UPI, card or net banking, each month"
                  disabled={busy}
                  checked={settings.oneTime}
                  onChange={(oneTime) => void save({ oneTime })}
                />
                <p className="mt-2 text-caption text-on-surface-variant">
                  Turning one off stops new approvals and payments. Autopay that is already approved
                  goes on.
                </p>
              </Panel>
              <Panel title="Real charges">
                <Toggle
                  label="Take real money"
                  hint="Off: nobody can be charged, whichever keys the server has"
                  disabled={busy}
                  checked={settings.realCharges}
                  onChange={(on) => (on ? setAsking(true) : void save({ realCharges: false }))}
                />
              </Panel>
              <Dialog
                open={asking}
                onClose={() => setAsking(false)}
                title="Take real money?"
                actions={
                  <>
                    <Button look="secondary" disabled={busy} onClick={() => setAsking(false)}>
                      Cancel
                    </Button>
                    <Button busy={busy} onClick={() => void save({ realCharges: true })}>
                      Take real money
                    </Button>
                  </>
                }
              >
                <p>
                  Once the server has live keys, restaurants can pay, and autopay charges what they
                  approved.
                </p>
              </Dialog>
            </div>
          );
        }}
      </Ready>
    </div>
  );
}
