import { callServer } from '@flicker/dock-sdk/ui';
import {
  ANSWER_MS,
  CARD,
  CodeCamera,
  GuestPicker,
  Hint,
  Problem,
  ROW,
  rupees,
  sayProblem,
  useWork,
  wholeNumber,
} from '@flicker/dock-sdk/counter';
import { Button, Field, Loading } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { dayText, PATH, readWallet, type Choices, type MemberView, type ShownPick } from './model';
import { REASONS } from './reasons';
import { pointsText } from './words';

export interface Person {
  readonly customerId: string;
  readonly name: string;
}

/** The code on the guest's phone, or a search by name or number. */
export function FindGuest({
  busy = false,
  mayAdd = true,
  onGuest,
}: {
  busy?: boolean;
  mayAdd?: boolean;
  onGuest: (person: Person) => void;
}) {
  const [scanning, setScanning] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { run, busy: finding } = useWork(REASONS);
  const find = (code: string) =>
    void run(async () => {
      const { guest } = await callServer<{ guest: MemberView | null }>(`${PATH}/guests/find`, {
        method: 'POST',
        body: { code },
      });
      if (guest === null || guest.deleted) setProblem('This code is not from this restaurant.');
      else onGuest({ customerId: guest.customerId, name: guest.name ?? 'Guest without a name' });
    }, setProblem);
  return (
    <div className="flex flex-col gap-4">
      <Problem text={problem} />
      {scanning && (
        <CodeCamera
          read={readWallet}
          onRead={(code) => {
            setScanning(false);
            find(code);
          }}
        />
      )}
      <Button
        look="secondary"
        busy={finding}
        onClick={() => {
          setProblem(undefined);
          setScanning(!scanning);
        }}
      >
        {scanning ? 'Search instead' : 'Scan the guest’s code'}
      </Button>
      {!scanning && (
        <GuestPicker
          busy={busy || finding}
          mayAdd={mayAdd}
          onPick={({ id, name }) =>
            onGuest({ customerId: id, name: name ?? 'Guest without a name' })
          }
        />
      )}
    </div>
  );
}

/** What can come off this bill now: offers, a code, or the guest's points. One of them, once. */
export function Choose({
  bill,
  customerId,
  onPick,
}: {
  bill: {
    readonly subtotalPaise: number;
    readonly orderIds: readonly string[];
    readonly correctsBillId: string | null;
  };
  customerId: string | null;
  onPick: (pick: ShownPick) => void;
}) {
  const about = JSON.stringify({ ...bill, customerId });
  const [found, setFound] = useState<{ for: string; choices: Choices }>();
  const [failed, setFailed] = useState<string>();
  const [again, setAgain] = useState(0);
  const [code, setCode] = useState('');
  const [typed, setTyped] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork(REASONS);

  useEffect(() => {
    const stop = new AbortController();
    setFailed(undefined);
    callServer<Choices>(`${PATH}/choices`, {
      method: 'POST',
      body: JSON.parse(about) as object,
      signal: stop.signal,
      timeoutMs: ANSWER_MS,
    }).then(
      (choices) => setFound({ for: about, choices }),
      (error: unknown) => !stop.signal.aborted && setFailed(sayProblem(error, REASONS)),
    );
    return () => stop.abort();
  }, [about, again]);

  const take = (what: object) =>
    void run(async () => {
      setProblem(undefined);
      const { pick } = await callServer<{ pick: ShownPick }>(`${PATH}/picks`, {
        method: 'POST',
        timeoutMs: ANSWER_MS,
        body: { id: crypto.randomUUID(), ...bill, customerId, what },
      });
      onPick(pick);
    }, setProblem);

  if (failed !== undefined) {
    return (
      <>
        <Problem text={failed} />
        <Button look="secondary" onClick={() => setAgain(again + 1)}>
          Try again
        </Button>
      </>
    );
  }
  if (found?.for !== about) return <Loading />;
  const { gifts, offers, points } = found.choices;
  const wanted = typed ?? String(points?.most ?? '');
  const using = points === null ? undefined : wholeNumber(wanted, points.least, points.most);
  return (
    <div className="flex flex-col gap-4">
      <Problem text={problem} />
      {gifts.length > 0 && (
        <ul aria-label="Gifts of this guest" className={CARD}>
          {gifts.map((g) => (
            <li key={g.giftId}>
              <button
                type="button"
                disabled={busy}
                className={`${ROW} justify-between disabled:opacity-60`}
                onClick={() => take({ giftId: g.giftId })}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="break-words text-label-lg">{g.name}</span>
                  <span className="text-on-surface-variant">
                    A gift, until {dayText(g.lastDay)}
                  </span>
                </span>
                <span className="shrink-0">{rupees(g.amountPaise)} off</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {offers.length > 0 && (
        <ul aria-label="Offers" className={CARD}>
          {offers.map((o) => (
            <li key={o.offerId}>
              <button
                type="button"
                disabled={busy}
                className={`${ROW} justify-between disabled:opacity-60`}
                onClick={() => take({ offerId: o.offerId })}
              >
                <span className="min-w-0 break-words text-label-lg">{o.name}</span>
                <span className="shrink-0">{rupees(o.amountPaise)} off</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {points && points.most > 0 && (
        <div className="flex flex-col gap-2">
          <Field
            label={`Points to use, of ${points.has.toLocaleString('en-IN')}`}
            inputMode="numeric"
            autoComplete="off"
            maxLength={8}
            value={wanted}
            error={
              using === undefined
                ? points.least === points.most
                  ? `Exactly ${points.least} can be used.`
                  : `From ${points.least} to ${points.most} can be used on this bill.`
                : undefined
            }
            onChange={(e) => setTyped(e.target.value)}
          />
          <Button
            busy={busy}
            disabled={using === undefined}
            onClick={() => take({ points: using })}
          >
            {using === undefined
              ? 'Use points'
              : `Use ${pointsText(using)}, ${rupees(using * points.pointPaise)} off`}
          </Button>
        </div>
      )}
      {points && points.most === 0 && (
        <Hint>
          {points.has < points.least
            ? `${pointsText(points.has)}. They can be used from ${points.least}.`
            : `${pointsText(points.has)}, but this bill is too small to use them.`}
        </Hint>
      )}
      {gifts.length === 0 && offers.length === 0 && points === null && (
        <Hint>No offer fits this bill by itself. Choose the guest, or type a code.</Hint>
      )}
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim() !== '') take({ code });
        }}
      >
        <Field
          className="min-w-0 grow"
          label="Coupon code"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={40}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <Button
          type="submit"
          look="secondary"
          className="shrink-0 whitespace-nowrap"
          busy={busy}
          disabled={code.trim().length < 3}
        >
          Use code
        </Button>
      </form>
    </div>
  );
}
