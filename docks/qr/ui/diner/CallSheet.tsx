import { Button, Field, Sheet } from '@flicker/ui';
import { useState } from 'react';
import { CALL_REASONS, type CallReason } from './data';
import type { OpenCall } from './use-calls';

export function CallSheet({
  calls,
  change,
  onClose,
}: {
  calls: readonly OpenCall[];
  change: (
    path: string,
    method: 'POST',
    body?: unknown,
    recordId?: string,
  ) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<CallReason>();
  const [problem, setProblem] = useState<string>();

  const act = async (reason: CallReason, work: () => Promise<string | undefined>) => {
    setBusy(reason);
    setProblem(undefined);
    setProblem(await work());
    setBusy(undefined);
  };

  const call = (reason: CallReason) => {
    const id = crypto.randomUUID();
    const text = reason === 'other' ? note.trim() : '';
    void act(reason, () =>
      change('/calls', 'POST', { id, reason, ...(text ? { note: text } : {}) }, id),
    );
  };

  return (
    <Sheet open onClose={onClose} title="Call your waiter">
      {problem && (
        <p role="alert" className="text-error">
          {problem}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {(Object.keys(CALL_REASONS) as CallReason[]).map((reason) => {
          const open = calls.find((c) => c.reason === reason);
          return (
            <li key={reason} className="flex flex-col gap-2">
              {open ? (
                <div className="flex min-h-touch items-center justify-between gap-3 rounded-md border border-primary bg-primary-container px-3 py-2 text-on-primary-container">
                  <span role="status">
                    <span className="block text-label-lg">{CALL_REASONS[reason]}</span>
                    {open.taken ? 'Your waiter is coming' : 'Called'}
                  </span>
                  {open.taken && open.mayCallAgain && (
                    <Button look="secondary" busy={busy === reason} onClick={() => call(reason)}>
                      Call again
                    </Button>
                  )}
                  {!open.taken && (
                    <Button
                      look="quiet"
                      busy={busy === reason}
                      aria-label={`Cancel: ${CALL_REASONS[reason]}`}
                      onClick={() =>
                        void act(reason, () => change(`/calls/${open.callId}/cancel`, 'POST'))
                      }
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  {reason === 'other' && (
                    <Field
                      label="What do you need? (optional)"
                      value={note}
                      maxLength={200}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  )}
                  <Button
                    block
                    look="secondary"
                    busy={busy === reason}
                    onClick={() => call(reason)}
                  >
                    {CALL_REASONS[reason]}
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
