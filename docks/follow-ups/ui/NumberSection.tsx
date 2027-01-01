import { callServer, useOnline } from '@flicker/dock-sdk/ui';
import { Hint, Problem, useWork } from '@flicker/dock-sdk/counter';
import { Button, Dialog, useToast } from '@flicker/ui';
import { useState } from 'react';
import { KIND_LIST, KIND_NAMES, PATH, type WhatsAppView } from './model';
import { REASONS } from './reasons';

/** The page where an owner connects the number. It may load Meta's form, and no other page may. */
const CONNECT = '/connect';

/** Why nothing goes now, and what the owner can do about it. */
const PROBLEMS: Readonly<Record<string, string>> = {
  payment:
    'WhatsApp has no working payment method. Add a card in WhatsApp Manager, under Overview. Messages go on within an hour.',
  access: 'WhatsApp does not let us in any more. Connect the number again.',
  blocked: 'WhatsApp blocked this account. WhatsApp Manager says why.',
  name: 'WhatsApp has not approved the name of this number yet. WhatsApp Manager shows it.',
  number:
    'WhatsApp could not set up this number. In WhatsApp Manager, switch off its two-step PIN, then connect it again.',
  busy: 'WhatsApp asked us to send less for now. Messages go on later by themselves.',
};

/** What WhatsApp still has to approve, in words. Nothing when all is well. */
function textsLeft({ texts }: NonNullable<WhatsAppView['number']>): string | undefined {
  const of = (state: 'waiting' | 'refused') =>
    KIND_LIST.filter((kind) => (texts[kind] ?? 'waiting') === state).map((k) => KIND_NAMES[k]);
  const [waiting, refused] = [of('waiting'), of('refused')];
  return (
    [
      waiting.length > 0 && `Waiting for WhatsApp to approve: ${waiting.join(', ')}.`,
      refused.length > 0 && `Not allowed by WhatsApp: ${refused.join(', ')}.`,
    ]
      .filter(Boolean)
      .join(' ') || undefined
  );
}

export function NumberSection({
  whatsApp: { possible, limit, number },
  isOwner,
  onChange,
}: {
  whatsApp: WhatsAppView;
  isOwner: boolean;
  onChange: () => void;
}) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [problem, setProblem] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [id] = useState(() => crypto.randomUUID());
  const allowed = possible && limit > 0;
  if (!allowed && number === null) {
    return (
      <Hint>
        {possible
          ? 'Messages can also go out without staff. Ask us to switch that on for your restaurant.'
          : 'Messages cannot go out without staff yet.'}
      </Hint>
    );
  }
  const disconnect = () =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/number/disconnect`, { method: 'POST', body: { id } });
      setAsking(false);
      toast('Number disconnected');
      onChange();
    }, setProblem);
  const wrong = number?.problem;
  const left = number === null ? undefined : textsLeft(number);
  return (
    <section aria-labelledby="number" className="flex flex-col gap-3">
      <h2 id="number" className="text-title">
        Your WhatsApp number
      </h2>
      {number === null ? (
        <p>
          Connect your own number, and messages go out without staff. Guests see your restaurant’s
          name. You pay WhatsApp for each message, with your own card.
        </p>
      ) : (
        <div className="panel flex flex-col gap-1 p-4">
          <p className="text-label-lg">{number.phone}</p>
          {number.name !== null && <p className="text-on-surface-variant">{number.name}</p>}
          {wrong != null ? (
            <Problem text={PROBLEMS[wrong] ?? 'Something is wrong at WhatsApp. Open WhatsApp Manager.'} />
          ) : number.status === 'starting' ? (
            <p>WhatsApp is setting it up. This can take some minutes.</p>
          ) : (
            <p>{left ?? 'Ready'}</p>
          )}
        </div>
      )}
      {!isOwner ? (
        <Hint>Only the owner can change this, signed in with their email.</Hint>
      ) : (
        <div className="flex flex-wrap gap-3">
          {(number === null || wrong === 'access' || wrong === 'number') && allowed && (
            <Button disabled={!online} onClick={() => window.location.assign(CONNECT)}>
              {number === null ? 'Connect number' : 'Connect again'}
            </Button>
          )}
          {number !== null && (
            <Button look="secondary" disabled={!online} onClick={() => setAsking(true)}>
              Disconnect
            </Button>
          )}
        </div>
      )}
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Disconnect this number?"
        actions={
          <>
            <Button look="secondary" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button look="danger" busy={busy} onClick={disconnect}>
              Disconnect
            </Button>
          </>
        }
      >
        <p>Messages stop going out without staff. Staff can press Send again.</p>
        <Problem text={problem} />
      </Dialog>
    </section>
  );
}
