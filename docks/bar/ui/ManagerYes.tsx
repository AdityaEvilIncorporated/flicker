import { ManagerYes } from '@flicker/dock-sdk/counter';
import { useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Sheet } from '@flicker/ui';
import { useState } from 'react';
import { Hint, post, Problem, problemText, useRecordId, useWork, Why } from './common';

/**
 * Takes something back with a reason. Who may not do it alone hands the device to a manager, whose PIN
 * counts for this one thing and this sum.
 */
export function TakeBack({
  open,
  onClose,
  onDone,
  title,
  note,
  button,
  usual,
  path,
  action,
  recordId,
  amountPaise,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
  title: string;
  note: string;
  button: string;
  usual: readonly string[];
  path: string;
  action: 'bills.void' | 'orders.cancel_accepted';
  recordId: string;
  amountPaise: number;
}) {
  const { can } = useSignedIn();
  const [reason, setReason] = useState<string>();
  const [asksManager, setAsksManager] = useState(false);
  const [problem, setProblem] = useState<string>();
  const changeId = useRecordId();
  const { run, busy } = useWork();
  const alone = can(action);

  const send = (approvalId: string | null) =>
    run(
      async () => {
        setProblem(undefined);
        await post(path, changeId({ path, reason }), { reason, approvalId });
        onDone();
      },
      (error) => setProblem(problemText(error)),
    );
  const close = () => {
    setAsksManager(false);
    setReason(undefined);
    setProblem(undefined);
    onClose();
  };
  return (
    <Sheet
      open={open}
      onClose={close}
      title={title}
      {...(asksManager
        ? {}
        : {
            actions: (
              <Button
                block
                look="danger"
                busy={busy}
                disabled={reason === undefined}
                onClick={() => (alone ? void send(null) : setAsksManager(true))}
              >
                {alone ? button : 'Ask a manager'}
              </Button>
            ),
          })}
    >
      {asksManager ? (
        <>
          <Problem text={problem} />
          <ManagerYes
            {...{ action, recordId, amountPaise }}
            disabled={busy}
            onYes={(approvalId) => void send(approvalId)}
          />
        </>
      ) : (
        <>
          <Hint>{note}</Hint>
          <Why usual={usual} onChange={setReason} />
          <Problem text={problem} />
        </>
      )}
    </Sheet>
  );
}
