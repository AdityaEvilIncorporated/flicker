import {
  callServer,
  useServer,
  useSignedIn,
  type DockSwitch,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import {
  Button,
  cx,
  Dialog,
  ErrorState,
  Field,
  Loading,
  OrderingOff,
  QrDisplay,
  Select,
  useToast,
} from '@flicker/ui';
import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { whatsappDigits } from '../../client/public-menu';
import { MENU_PATH } from '../staff/model';
import { menuLink } from './address';
import LookScreen from './LookScreen';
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
export default function PublicMenuScreen({ canChange, rest }: ScreenProps) {
  if (!canChange) {
    return <p>Menu is switched off, so diners cannot open it.</p>;
  }
  if (rest === 'look') return <LookScreen />;
  return (
    // Paper is white, in dark mode too.
    <div className="mx-auto flex w-full max-w-md flex-col gap-6 print:text-black">
      <a
        href="#/d/menu/public/look"
        className="flex min-h-touch items-center justify-between gap-3 rounded-md border border-outline-variant bg-surface-bright px-3 py-2 print:hidden"
      >
        <span>
          <span className="block text-label-lg">Menu look</span>
          <span className="block text-caption text-on-surface-variant">
            Logo, cover photo and colours
          </span>
        </span>
        <ChevronRight aria-hidden className="size-5 shrink-0" />
      </a>
      <PrintedCodes />
      <WhatsappNumber />
    </div>
  );
}

function PrintedCodes() {
  const toast = useToast();
  // Its codes name the table to staff too, so with it on there is one place to print them.
  const qrOn = useSignedIn().isOn('qr');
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
      toast('New code made. Print it again.', { about: 'menu code' });
    } catch {
      toast('The code was not changed. Try again.', { failed: true, about: 'menu code' });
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
                () => toast('Link copied', { about: 'menu link' }),
                () =>
                  toast('Could not copy. Select the link instead.', {
                    failed: true,
                    about: 'menu link',
                  }),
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
          <p>
            Every printed copy of the old code stops working at once
            {qrOn ? '. Table codes from QR ordering go on working.' : ', table codes too.'}
          </p>
        </Dialog>
      </section>
      {qrOn ? (
        <TableCodesLink />
      ) : (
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
      )}
    </>
  );
}

function TableCodesLink() {
  return (
    <a
      href="#/d/qr/places"
      className="flex min-h-touch items-center justify-between gap-3 rounded-md border border-outline-variant bg-surface-bright px-3 py-2 print:hidden"
    >
      <span>
        <span className="block text-label-lg">Codes for tables</span>
        <span className="block text-caption text-on-surface-variant">
          Print them in QR ordering. A table code printed on this page cannot call a waiter.
        </span>
      </span>
      <ChevronRight aria-hidden className="size-5 shrink-0" />
    </a>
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
  const value = (dockId: string, key: string) =>
    data.docks.find((d) => d.dockId === dockId)?.settings.find((s) => s.key === key)?.value;
  const saved = value('menu', 'whatsappNumber');
  const number = typeof saved === 'string' ? saved : '';
  return (
    <>
      <NumberForm saved={number} onSaved={() => reload()} />
      <Where
        hasNumber={number !== ''}
        takeaway={value('menu', 'whatsappTakeaway') !== false}
        takeawayInApp={value('menu', 'takeawayInApp') === true}
        tables={value('menu', 'whatsappTables') !== false}
        qrOnWhatsapp={value('qr', 'tableOrdersOnWhatsapp') === true}
        onSaved={() => reload()}
      />
    </>
  );
}

/** Where orders go. A table or a takeaway has WhatsApp or the app, never both. */
function Where({
  hasNumber,
  takeaway,
  takeawayInApp,
  tables,
  qrOnWhatsapp,
  onSaved,
}: {
  hasNumber: boolean;
  takeaway: boolean;
  takeawayInApp: boolean;
  tables: boolean;
  qrOnWhatsapp: boolean;
  onSaved: () => void;
}) {
  const toast = useToast();
  const { data, error, reload } = useServer<{ docks: readonly DockSwitch[] }>(
    '/api/docks/switches',
  );
  const { orderingOff } = useSignedIn();
  const [busy, setBusy] = useState(false);
  if (!data) {
    return error ? (
      <ErrorState
        title="Could not load where orders go"
        action={<Button onClick={() => reload()}>Try again</Button>}
      >
        Check the internet, then try again.
      </ErrorState>
    ) : (
      <Loading rows={2} />
    );
  }
  const qrOn = data.docks.some((d) => d.dockId === 'qr' && d.state === 'on');
  const ordersOn = data.docks.some((d) => d.dockId === 'orders' && d.state === 'on');
  const onWhatsapp = tables && (!qrOn || qrOnWhatsapp);
  if (!hasNumber && !ordersOn) return null;
  // With Orders off, only WhatsApp is offered, whatever was chosen before.
  const takeawayTo = ordersOn && takeawayInApp ? 'app' : takeaway && hasNumber ? 'whatsapp' : 'off';

  const save = async (changes: readonly (readonly [string, Record<string, boolean>])[]) => {
    setBusy(true);
    try {
      for (const [dock, body] of changes) {
        await callServer(`/api/settings/${dock}`, { method: 'PATCH', body });
      }
      toast('Saved', { about: 'where orders go' });
    } catch {
      toast('Not saved. Try again.', { failed: true, about: 'where orders go' });
    } finally {
      // The first of two changes may have been saved.
      onSaved();
      setBusy(false);
    }
  };

  const chooseTakeaway = (to: 'whatsapp' | 'app' | 'off') => {
    // WhatsApp stays switched on under the app, for when Orders is off.
    const changes: [string, Record<string, boolean>][] = [
      ['menu', { whatsappTakeaway: to !== 'off', takeawayInApp: to === 'app' }],
    ];
    if (ordersOn) changes.push(['orders', { takeawayOrdersOnWhatsapp: to !== 'app' }]);
    return save(changes);
  };

  const chooseTables = (to: 'whatsapp' | 'other') => {
    const whatsapp = to === 'whatsapp';
    if (!qrOn) return save([['menu', { whatsappTables: whatsapp }]]);
    if (!whatsapp) return save([['qr', { tableOrdersOnWhatsapp: false }]]);
    return save([
      ['menu', { whatsappTables: true }],
      ['qr', { tableOrdersOnWhatsapp: true }],
    ]);
  };

  return (
    <section aria-label="Where orders go" className="flex flex-col gap-3 print:hidden">
      {orderingOff && <OrderingOff />}
      <Select
        label="Takeaway orders go to"
        value={takeawayTo}
        options={[
          ...(hasNumber ? [{ value: 'whatsapp' as const, label: 'WhatsApp' }] : []),
          ...(ordersOn ? [{ value: 'app' as const, label: 'The app (Orders)' }] : []),
          { value: 'off' as const, label: 'Nowhere, diners ask at the counter' },
        ]}
        disabled={busy}
        onChange={(to) => void chooseTakeaway(to)}
      />
      {hasNumber && (
        <Select
          label="Table orders go to"
          value={onWhatsapp ? 'whatsapp' : 'other'}
          options={[
            { value: 'whatsapp', label: 'WhatsApp' },
            {
              value: 'other',
              label: qrOn ? 'The app (QR ordering)' : 'Nowhere, diners ask a waiter',
            },
          ]}
          disabled={busy}
          onChange={(to) => void chooseTables(to)}
        />
      )}
      {hasNumber && (
        <p className="text-caption text-on-surface-variant">
          {qrOn
            ? 'Diners can call a waiter from their table code either way.'
            : 'Calling a waiter from the table code needs QR ordering.'}
        </p>
      )}
    </section>
  );
}

const problemWith = (number: string) =>
  number !== '' && whatsappDigits(number) === null
    ? 'Enter a 10 digit mobile number, or the number with its country code.'
    : undefined;

function NumberForm({ saved, onSaved }: { saved: string; onSaved: () => void }) {
  const toast = useToast();
  const [typed, setTyped] = useState(saved);
  // It may have been typed in the setup steps, which take any text.
  const [problem, setProblem] = useState(() => problemWith(saved));
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const number = typed.trim();
    const wrong = problemWith(number);
    if (wrong !== undefined) {
      setProblem(wrong);
      return;
    }
    setBusy(true);
    try {
      await callServer('/api/settings/menu', {
        method: 'PATCH',
        body: { whatsappNumber: number },
      });
      toast(number === '' ? 'WhatsApp ordering is off' : 'Number saved', { about: 'number' });
      onSaved();
    } catch {
      toast('The number may not have saved. Check it and try again.', {
        failed: true,
        about: 'number',
      });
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
        hint="Diners send their order to this number. Leave it empty to turn WhatsApp ordering off."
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
