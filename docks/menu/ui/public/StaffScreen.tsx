import { callServer, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, cx, Dialog, ErrorState, Field, Loading, QrDisplay, useToast } from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import { whatsappDigits } from '../../client/public-menu';
import { MENU_PATH } from '../staff/model';
import { menuLink } from './address';
import { tableLabel, tableNames } from './table';

interface Code {
  readonly id: string;
  readonly code: string;
}

interface DockSettings {
  readonly docks: readonly {
    readonly dockId: string;
    readonly settings: readonly { readonly key: string; readonly value: unknown }[];
  }[];
}

/** What the restaurant hands to diners: the code to print, and the number orders go to. */
export default function PublicMenuScreen({ canChange }: ScreenProps) {
  if (!canChange) {
    return <p>Menu is switched off, so diners cannot open it.</p>;
  }
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <PrintedCodes />
      <WhatsappNumber />
    </div>
  );
}

function PrintedCodes() {
  const toast = useToast();
  const [code, setCode] = useState<Code>();
  const [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');
  /** Which codes go on paper. The print box opens once the page shows only those. */
  const [printing, setPrinting] = useState<'menu' | 'tables'>();
  useEffect(() => {
    if (!printing) return;
    // Some phones return from print() before the page is drawn, so it is put back only afterwards.
    const done = () => setPrinting(undefined);
    window.addEventListener('afterprint', done, { once: true });
    window.print();
    return () => window.removeEventListener('afterprint', done);
  }, [printing]);

  const load = useCallback(() => {
    setFailed(false);
    callServer<Code>(`${MENU_PATH}/public-code`, { method: 'POST', body: {} }).then(setCode, () =>
      setFailed(true),
    );
  }, []);
  useEffect(load, [load]);

  if (failed) {
    return (
      <ErrorState title="Could not get the code" action={<Button onClick={load}>Try again</Button>}>
        Check the internet, then try again.
      </ErrorState>
    );
  }
  if (!code) return <Loading />;
  const link = menuLink(window.location, code.code);

  const replace = async () => {
    setBusy(true);
    try {
      setCode(
        await callServer<Code>(`${MENU_PATH}/public-code/replace`, {
          method: 'POST',
          body: { codeId: code.id },
        }),
      );
      setAsking(false);
      toast('New code made. Print it again.');
    } catch {
      toast('The code was not changed. Try again.', { failed: true });
    } finally {
      setBusy(false);
    }
  };

  const { names: tables, problem } = tableNames(typed);

  return (
    <>
      <section
        aria-labelledby="printed"
        className={cx('flex flex-col gap-3', printing === 'tables' && 'print:hidden')}
      >
        <h2 id="printed" className="text-title">
          Code to print
        </h2>
        <p>Diners scan it to read the menu. They do not sign in.</p>
        <QrDisplay value={link} label="Code that opens the menu" />
        <p className="break-all text-center text-caption text-on-surface-variant">{link}</p>
        <div className="flex flex-wrap justify-center gap-2 print:hidden">
          <Button onClick={() => (printing === 'menu' ? window.print() : setPrinting('menu'))}>
            Print
          </Button>
          <Button
            look="secondary"
            onClick={() =>
              void navigator.clipboard.writeText(link).then(
                () => toast('Link copied'),
                () => toast('Could not copy. Select the link instead.', { failed: true }),
              )
            }
          >
            Copy link
          </Button>
          <Button look="quiet" onClick={() => setAsking(true)}>
            Make a new code
          </Button>
        </div>
        <Dialog
          open={asking}
          onClose={() => setAsking(false)}
          title="Make a new code?"
          actions={
            <>
              <Button look="secondary" onClick={() => setAsking(false)}>
                Keep this one
              </Button>
              <Button look="danger" busy={busy} onClick={() => void replace()}>
                Make a new code
              </Button>
            </>
          }
        >
          <p>Every printed copy of the old code stops working at once, table codes too.</p>
        </Dialog>
      </section>
      <section
        aria-labelledby="tables"
        className={cx('flex flex-col gap-3', printing !== 'tables' && 'print:hidden')}
      >
        <h2 id="tables" className="text-title print:hidden">
          Codes for tables
        </h2>
        <Field
          label="Table numbers"
          className="print:hidden"
          value={typed}
          maxLength={1000}
          error={problem}
          hint="Such as 1-12, or A1, A2, Patio. Orders from a table's code name the table."
          onChange={(e) => setTyped(e.target.value)}
        />
        {tables.length > 0 && (
          <>
            <Button
              className="print:hidden"
              onClick={() => (printing === 'tables' ? window.print() : setPrinting('tables'))}
            >
              Print {tables.length} table {tables.length === 1 ? 'code' : 'codes'}
            </Button>
            <ul className="grid grid-cols-2 gap-3">
              {tables.map((table) => (
                <li key={table} className="flex break-inside-avoid flex-col gap-1 text-center">
                  <QrDisplay
                    value={menuLink(window.location, code.code, table)}
                    label={`Code for ${tableLabel(table)}`}
                  />
                  <span className="break-words text-label-lg">{tableLabel(table)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
}

function WhatsappNumber() {
  const { data, error, reload } = useServer<DockSettings>('/api/settings');
  if (!data) {
    return error ? (
      <ErrorState
        title="Could not load the number"
        action={<Button onClick={() => reload()}>Try again</Button>}
      >
        {error.code === 'OFFLINE' ? 'Check the internet, then try again.' : error.message}
      </ErrorState>
    ) : (
      <Loading rows={1} />
    );
  }
  const saved = data.docks
    .find((d) => d.dockId === 'menu')
    ?.settings.find((s) => s.key === 'whatsappNumber')?.value;
  return <NumberForm saved={typeof saved === 'string' ? saved : ''} onSaved={() => reload()} />;
}

function NumberForm({ saved, onSaved }: { saved: string; onSaved: () => void }) {
  const toast = useToast();
  const [typed, setTyped] = useState(saved);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const number = typed.trim();
    if (number !== '' && whatsappDigits(number) === null) {
      setProblem('Enter a 10 digit mobile number, or the number with its country code.');
      return;
    }
    setBusy(true);
    try {
      await callServer('/api/settings/menu', {
        method: 'PATCH',
        body: { whatsappNumber: number },
      });
      toast(number === '' ? 'WhatsApp ordering is off' : 'Number saved');
      onSaved();
    } catch {
      toast('The number may not have saved. Check it and try again.', { failed: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-3 print:hidden"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="text-title">Orders on WhatsApp</h2>
      <Field
        label="Restaurant's WhatsApp number"
        type="tel"
        inputMode="tel"
        maxLength={20}
        value={typed}
        error={problem}
        hint="Diners send their order to this number. Leave it empty to turn ordering off."
        onChange={(e) => {
          setTyped(e.target.value);
          setProblem(undefined);
        }}
      />
      <Button type="submit" busy={busy} disabled={typed.trim() === saved}>
        Save number
      </Button>
    </form>
  );
}
