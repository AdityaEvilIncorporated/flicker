import { Button, Checkbox, Field, useToast } from '@flicker/ui';
import { ChevronRight } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { callServer, useDevice, useOnline } from '../ui/index';
import { ANSWER_MS, CARD, Hint, Problem, ROW, sayProblem, useWork } from './parts';

export interface PickedGuest {
  readonly id: string;
  readonly name: string | null;
}
type Found = PickedGuest & { readonly hasPhone: boolean };

/** Digits, spaces and a plus are a phone number. Anything else is a name. */
const isNumber = (text: string) => /^[+\d][\d\s-]*$/.test(text);

/** Longer than between two letters, shorter than a wait. */
const PAUSE_MS = 300;
const REASONS = {};

/**
 * Finds a guest in the restaurant's list by a part of the name or the whole number, or adds them. What
 * is typed never goes into an address. Whoever uses it needs `customers.use`.
 */
export function GuestPicker({
  onPick,
  busy = false,
  mayAdd = true,
}: {
  onPick: (guest: PickedGuest) => void;
  busy?: boolean;
  mayAdd?: boolean;
}) {
  const online = useOnline();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ for: string; guests: readonly Found[] }>();
  const [problem, setProblem] = useState<string>();
  const [adding, setAdding] = useState(false);
  const wanted = text.trim();

  useEffect(() => {
    if (wanted.length < 2 || !online) return undefined;
    const stop = new AbortController();
    const soon = setTimeout(() => {
      callServer<{ customers: Found[] }>('/api/customers/search', {
        method: 'POST',
        body: { text: wanted, limit: 8 },
        signal: stop.signal,
        timeoutMs: ANSWER_MS,
      }).then(
        ({ customers }) => {
          setProblem(undefined);
          setFound({ for: wanted, guests: customers });
        },
        (error: unknown) => !stop.signal.aborted && setProblem(sayProblem(error, REASONS)),
      );
    }, PAUSE_MS);
    return () => {
      clearTimeout(soon);
      stop.abort();
    };
  }, [wanted, online]);

  if (adding) {
    return <NewGuest text={wanted} busy={busy} onAdded={onPick} onBack={() => setAdding(false)} />;
  }
  const guests = wanted.length >= 2 && found?.for === wanted ? found.guests : undefined;
  return (
    <div className="flex flex-col gap-3">
      <Field
        label="Guest’s phone number or name"
        type="search"
        autoComplete="off"
        spellCheck={false}
        maxLength={120}
        value={text}
        disabled={!online}
        onChange={(e) => setText(e.target.value)}
      />
      <Problem text={problem} />
      {guests && guests.length > 0 && (
        <ul aria-label="Guests" className={CARD}>
          {guests.map((guest) => (
            <li key={guest.id}>
              <button
                type="button"
                disabled={busy}
                className={`${ROW} disabled:opacity-60`}
                onClick={() => onPick(guest)}
              >
                <span className="min-w-0 grow truncate text-label-lg">
                  {guest.name ?? 'Guest without a name'}
                </span>
                <ChevronRight aria-hidden className="size-5 shrink-0" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {guests?.length === 0 && (
        <Hint>
          Nobody found. {isNumber(wanted) ? 'Check the number' : 'Try the whole phone number'}
          {mayAdd ? ', or add them.' : '.'}
        </Hint>
      )}
      {mayAdd && guests && (
        <Button look="secondary" onClick={() => setAdding(true)}>
          Add a new guest
        </Button>
      )}
    </div>
  );
}

function NewGuest({
  text,
  busy,
  onAdded,
  onBack,
}: {
  text: string;
  busy: boolean;
  onAdded: (guest: PickedGuest) => void;
  onBack: () => void;
}) {
  const [phone, setPhone] = useState(isNumber(text) ? text : '');
  const [name, setName] = useState(isNumber(text) ? '' : text);
  const [agreed, setAgreed] = useState(false);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  const { run, busy: saving } = useWork(REASONS);
  const toast = useToast();
  // The yes is kept with the place where it was given, which only a shared device knows.
  const mayAsk = useDevice() !== undefined;
  const change = (set: (value: string) => void) => (value: string) => {
    set(value);
    setId(crypto.randomUUID());
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    void run(
      async () => {
        setProblem(undefined);
        const guest = await callServer<Found & { existing: boolean }>('/api/customers', {
          method: 'POST',
          recordId: id,
          body: {
            id,
            ...(name.trim() ? { name: name.trim() } : {}),
            ...(phone.trim() ? { phone: phone.replaceAll(/[\s-]/g, '') } : {}),
          },
        });
        if (guest.existing) toast('This number was already on your list');
        if (agreed) {
          await callServer(`/api/customers/${guest.id}/consent`, {
            method: 'POST',
            body: { agreed: true },
          });
        }
        onAdded(guest);
      },
      (words) => setProblem(words),
    );
  };
  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <Field
        label="Phone number"
        type="tel"
        inputMode="tel"
        autoComplete="off"
        maxLength={20}
        value={phone}
        onChange={(e) => change(setPhone)(e.target.value)}
      />
      <Field
        label="Name"
        autoComplete="off"
        maxLength={120}
        value={name}
        onChange={(e) => change(setName)(e.target.value)}
      />
      {mayAsk && (
        <Checkbox
          label="They agree to get messages"
          hint="Ask them first. They can say no at any time."
          checked={agreed}
          onChange={setAgreed}
        />
      )}
      <Problem text={problem} />
      <div className="flex gap-2">
        <Button look="secondary" onClick={onBack}>
          Back
        </Button>
        <Button
          type="submit"
          className="grow"
          busy={saving || busy}
          disabled={!name.trim() && !phone.trim()}
        >
          Add guest
        </Button>
      </div>
    </form>
  );
}
