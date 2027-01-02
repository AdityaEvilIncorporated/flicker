import { callServer, useDevice, useServer, type PartProps } from '@flicker/dock-sdk/ui';
import { Button, useToast } from '@flicker/ui';
import { ChevronRight, IndianRupee } from 'lucide-react';
import { useRef, useState } from 'react';
import { ANSWER_MS, Problem, problemText, refusalOf, useWork } from './common';
import { billHref, PAYMENTS_PATH, rupees, type Claim } from './model';
import { useRingHere } from './ringing';

interface Said extends Claim {
  readonly billId: string;
}

/**
 * Records what staff saw in the restaurant's own UPI app. It counts once, however often it is tapped.
 * `over`: it may be written down already, so staff are asked on the bill.
 */
function useAnswer(onDone: () => void) {
  const toast = useToast();
  const { run, busy } = useWork();
  const [problem, setProblem] = useState<string>();
  const [over, setOver] = useState<string>();
  const ids = useRef(new Map<string, string>());
  const send = (claim: Claim, how: 'confirm' | 'answer', body: object, done: string) => {
    const key = `${claim.id} ${how}`;
    const recordId = ids.current.get(key) ?? crypto.randomUUID();
    ids.current.set(key, recordId);
    return run(
      async () => {
        setProblem(undefined);
        await callServer(`${PAYMENTS_PATH}/claims/${claim.id}/${how}`, {
          ...{ method: 'POST', recordId, timeoutMs: ANSWER_MS, body },
        });
        toast(done);
        onDone();
      },
      (error) => {
        const reason = refusalOf(error);
        if (reason === 'claim_over' || reason === 'claim_maybe_taken') {
          setOver(claim.id);
          return onDone();
        }
        setProblem(problemText(error));
        if (reason === 'claim_answered') onDone();
      },
    );
  };
  return {
    ...{ busy, problem, over },
    confirm: (claim: Claim, more = false) =>
      send(claim, 'confirm', { more }, `${rupees(claim.amountPaise)} received`),
    answer: (claim: Claim, outcome: 'not_arrived' | 'counted', done: string) =>
      send(claim, 'answer', { outcome }, done),
  };
}

/** On a bill: the guests who are paying it by UPI. */
export function BillClaims({
  claims,
  duePaise,
  isVoid,
  mayAnswer,
  onDone,
}: {
  claims: readonly Claim[];
  duePaise: number;
  isVoid: boolean;
  /** On a shared device, by somebody who may take money. */
  mayAnswer: boolean;
  onDone: () => void;
}) {
  const { busy, problem, over, confirm, answer } = useAnswer(onDone);
  if (claims.length === 0) return null;
  return (
    <ul aria-label="Paid from the table" className="flex flex-col gap-3">
      {claims.map((claim) => {
        const sum = rupees(claim.amountPaise);
        const isMore = claim.amountPaise > duePaise;
        const isOver = isVoid || isMore || claim.maybeTaken === true || over === claim.id;
        const notCome = (
          <Button
            look="secondary"
            className={isOver ? 'col-span-2' : ''}
            busy={busy}
            onClick={() =>
              void answer(
                claim,
                'not_arrived',
                duePaise === 0
                  ? 'Done. Nothing was added.'
                  : `${claim.placeName} is asked to check`,
              )
            }
          >
            It did not come
          </Button>
        );
        return (
          <li
            key={claim.id}
            className="flex flex-col gap-3 rounded bg-secondary-container p-3 text-on-secondary-container"
          >
            <p>
              <span className="block text-title">
                {claim.placeName} is paying {sum} by UPI
              </span>
              {isVoid
                ? 'This bill is void. If the money came, send it back from your UPI app.'
                : duePaise === 0
                  ? 'The bill is paid already. Is this money in it?'
                  : isMore
                    ? `Only ${rupees(duePaise)} is still to pay. Was this money taken down already?`
                    : isOver
                      ? `A UPI payment of ${sum} is written down already. Is it the same money?`
                      : 'Look in your UPI app or listen to the speaker. This page cannot see the money.'}
            </p>
            {mayAnswer && (
              <div className="grid grid-cols-2 gap-2">
                {isOver ? (
                  <>
                    <Button
                      busy={busy}
                      onClick={() => void answer(claim, 'counted', 'Done. Nothing was added.')}
                    >
                      {isVoid ? 'Done' : 'Yes, it is counted'}
                    </Button>
                    {!isVoid && (
                      <Button
                        look="secondary"
                        busy={busy}
                        onClick={() => void confirm(claim, true)}
                      >
                        No, it came as well
                      </Button>
                    )}
                    {!isVoid && notCome}
                  </>
                ) : (
                  <>
                    <Button busy={busy} onClick={() => void confirm(claim)}>
                      {sum} came
                    </Button>
                    {notCome}
                  </>
                )}
              </div>
            )}
          </li>
        );
      })}
      <Problem text={problem} />
    </ul>
  );
}

/** On the home screen: who waits for somebody to look whether their money came. */
export default function ClaimsPart({ canChange }: PartProps) {
  const { data, reload } = useServer<{ claims: Said[] }>(`${PAYMENTS_PATH}/claims`, { live: true });
  const device = useDevice();
  const claims = data?.claims ?? [];
  useRingHere(claims.map((claim) => claim.id));
  const { busy, problem, over, confirm } = useAnswer(() => reload());
  return (
    <>
      {claims.map((claim) => (
        <li key={claim.id} className="flex min-h-touch items-center gap-3 px-3 py-2">
          <a
            href={billHref(claim.billId)}
            className="flex min-h-touch min-w-0 grow items-center gap-3"
          >
            <IndianRupee aria-hidden className="size-5 shrink-0" />
            <span className="min-w-0 grow break-words">
              {claim.placeName} is paying {rupees(claim.amountPaise)} by UPI
            </span>
            {(!device || !canChange || over === claim.id) && (
              <ChevronRight aria-hidden className="size-5 shrink-0" />
            )}
          </a>
          {device && canChange && over !== claim.id && (
            <Button
              busy={busy}
              aria-label={`It came, ${rupees(claim.amountPaise)} from ${claim.placeName}`}
              onClick={() => void confirm(claim)}
            >
              It came
            </Button>
          )}
        </li>
      ))}
      {problem && (
        <li className="p-3">
          <Problem text={problem} />
        </li>
      )}
    </>
  );
}
