import { callServer, useOnline, useServer, type PartProps } from '@flicker/dock-sdk/ui';
import { Hint, Problem, rupees, useWork } from '@flicker/dock-sdk/counter';
import { Button, Sheet } from '@flicker/ui';
import { useState } from 'react';
import { FindGuest, type Person } from './Choose';
import { PayWithCredit } from './Credit';
import { nameOf, PATH, type MemberView, type OnBill, type Ready } from './model';
import { REASONS } from './reasons';

/** Where a bill is paid: with money that a guest paid ahead. Nothing shows while nobody has any. */
export default function BillCredit({ context }: PartProps) {
  const { billId, unsent } = context;
  // The server does not know this one yet.
  if (!billId || unsent === 'yes') return null;
  return <OnThisBill billId={billId} />;
}

function OnThisBill({ billId }: { billId: string }) {
  const ready = useServer<Ready>(`${PATH}/ready`, { live: true });
  const bill = useServer<OnBill>(`${PATH}/bills/${billId}`, { live: true });
  const online = useOnline();
  const [finding, setFinding] = useState(false);
  const [chosen, setChosen] = useState<MemberView>();
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork(REASONS);
  if (!bill.data?.credit || !ready.data) return null;
  const { credit, guest } = bill.data;
  const { paidPaise, duePaise } = credit;
  const mayPay = duePaise > 0 && (guest === null ? ready.data.hasCredit : guest.creditPaise > 0);
  if (paidPaise === 0 && !mayPay) return null;
  const find = ({ customerId, name }: Person) =>
    void run(async () => {
      setProblem(undefined);
      const { guest: found } = await callServer<{ guest: MemberView | null }>(
        `${PATH}/guests/find`,
        { method: 'POST', body: { customerId } },
      );
      if (!found?.creditPaise) return setProblem(`${name} has no prepaid credit.`);
      setFinding(false);
      setChosen(found);
    }, setProblem);
  return (
    <section aria-label="Prepaid credit" className="flex flex-col gap-2">
      {paidPaise > 0 && <Hint>{rupees(paidPaise)} was paid with prepaid credit.</Hint>}
      {mayPay && (
        <Button
          block
          look="secondary"
          disabled={!online}
          onClick={() => {
            // A payment since would change what is left.
            bill.reload();
            if (guest === null) setFinding(true);
            else setChosen(guest);
          }}
        >
          {guest === null
            ? 'Pay with prepaid credit'
            : `Use ${nameOf(guest)}’s credit, ${rupees(guest.creditPaise)}`}
        </Button>
      )}
      {finding && (
        <Sheet open onClose={() => setFinding(false)} title="Whose credit?">
          <Problem text={problem} />
          <FindGuest busy={busy} mayAdd={false} onGuest={find} />
        </Sheet>
      )}
      {chosen && (
        <PayWithCredit
          key={duePaise}
          {...{ billId, duePaise, noted: chosen }}
          onClose={() => setChosen(undefined)}
          onDone={() => {
            setChosen(undefined);
            bill.reload();
          }}
        />
      )}
    </section>
  );
}
