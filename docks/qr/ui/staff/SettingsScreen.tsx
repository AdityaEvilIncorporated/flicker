import { callServer, useServer, useSignedIn, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, Field, OrderingOff, Sheet, Toggle, useToast } from '@flicker/ui';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Header, Rows, Stale, useAction, useMe, useOnline, Waiting } from './common';
import { QR_PATH, SETTINGS_HREF, type Service } from './model';

interface DockSettings {
  readonly docks: readonly {
    readonly dockId: string;
    readonly settings: readonly { readonly key: string; readonly value: unknown }[];
  }[];
}

const WHO = [
  { value: 'any_waiter', label: 'Any waiter' },
  { value: 'super_waiters', label: 'Chosen waiters' },
  { value: 'reception_or_manager', label: 'Reception or manager' },
  { value: 'manager_only', label: 'Manager only' },
] as const;
type Who = (typeof WHO)[number]['value'];

const CHECK = [
  { value: 'every_order', label: 'Every order' },
  { value: 'first_order', label: 'First order of each visit' },
] as const;

const patch = (body: object) => callServer('/api/settings/qr', { method: 'PATCH', body });

/** `settings` is the list, `settings/who` who may accept, `settings/check` what they check. */
export default function SettingsScreen({ canChange, rest }: ScreenProps) {
  const service = useServer<Service>(`${QR_PATH}/service`, { live: true });
  const me = useMe();
  const online = useOnline();
  if (!service.data || !me.loaded) {
    return <Waiting what="the settings" error={service.error} reload={() => service.reload()} />;
  }
  const mayChange = canChange && online;
  if (me.manage) {
    return (
      <Managed
        service={service.data}
        rest={rest}
        mayChange={mayChange}
        error={service.error}
        reload={() => service.reload()}
      />
    );
  }
  // The counter: pause, and the waiting time. The server lets no one else choose the rest.
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header title="QR ordering" />
      <Stale error={service.error} />
      <ServiceRows
        service={service.data}
        mayChange={mayChange && me.pause}
        reload={() => service.reload()}
      />
    </div>
  );
}

function ServiceRows({
  service,
  mayChange,
  onWhatsapp = false,
  reload,
  children,
}: {
  service: Service;
  /** Table orders go to WhatsApp, as far as this person can know. */
  onWhatsapp?: boolean;
  mayChange: boolean;
  reload: () => void;
  children?: React.ReactNode;
}) {
  const { run, busy } = useAction(reload);
  const { orderingOff } = useSignedIn();
  const [timing, setTiming] = useState(false);
  const [minutes, setMinutes] = useState('');
  const toast = useToast();
  const put = (body: object) =>
    run(
      () => callServer(`${QR_PATH}/service`, { method: 'PUT', body }),
      undefined,
      Object.keys(body).join(),
    );
  const typed = Number(minutes);
  const valid = minutes === '' || (Number.isInteger(typed) && typed >= 1 && typed <= 240);
  return (
    <>
      {orderingOff && <OrderingOff />}
      <div className="rounded-md border border-outline-variant bg-surface-bright px-3 py-1">
        <Toggle
          label="Take QR orders"
          hint={
            onWhatsapp
              ? 'Only for orders in the app. Table orders go to WhatsApp, and this does not stop them. Diners can call a waiter either way.'
              : 'When off: nothing can be ordered in the app. Diners can still see the menu and call a waiter.'
          }
          checked={!service.paused}
          disabled={!mayChange || busy}
          onChange={(on) => void put({ paused: !on })}
        />
      </div>
      <Rows>
        {children}
        <li>
          <Choice
            title="Wait time shown to diners"
            value={service.waitMinutes === null ? 'Not shown' : `${service.waitMinutes} min`}
            disabled={!mayChange}
            onClick={() => {
              setMinutes(service.waitMinutes === null ? '' : String(service.waitMinutes));
              setTiming(true);
            }}
          />
        </li>
      </Rows>
      <Sheet open={timing} onClose={() => setTiming(false)} title="Wait time shown to diners">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void put({ waitMinutes: minutes === '' ? null : typed }).then((saved) => {
              if (!saved) return;
              toast('Saved');
              setTiming(false);
            });
          }}
        >
          <Field
            label="Minutes"
            type="number"
            inputMode="numeric"
            value={minutes}
            hint="Leave it empty to show no time."
            error={valid ? undefined : 'From 1 to 240 minutes.'}
            onChange={(e) => setMinutes(e.target.value)}
          />
          <Button type="submit" busy={busy} disabled={!valid}>
            Save
          </Button>
        </form>
      </Sheet>
    </>
  );
}

function Choice({
  title,
  value,
  disabled,
  onClick,
}: {
  title: string;
  value: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex min-h-touch w-full items-center gap-3 px-3 py-2 text-left disabled:opacity-60"
    >
      <span className="min-w-0 grow">
        <span className="block text-label-lg">{title}</span>
        <span className="block">{value}</span>
      </span>
      <ChevronRight aria-hidden className="size-5 shrink-0" />
    </button>
  );
}

function Managed({
  service,
  rest,
  mayChange,
  error,
  reload,
}: {
  service: Service;
  rest: string;
  mayChange: boolean;
  error: Parameters<typeof Stale>[0]['error'];
  reload: () => void;
}) {
  const settings = useServer<DockSettings>('/api/settings', { live: { settings: true } });
  const [limiting, setLimiting] = useState(false);
  if (!settings.data) {
    return <Waiting what="the settings" error={settings.error} reload={() => settings.reload()} />;
  }
  const { docks } = settings.data;
  const valueOf = (dockId: string, key: string) =>
    docks.find((d) => d.dockId === dockId)?.settings.find((s) => s.key === key)?.value;
  const value = (key: string) => valueOf('qr', key);
  const who = WHO.find((w) => w.value === value('approverMode'))?.value ?? 'any_waiter';
  const check = CHECK.find((c) => c.value === value('acceptMode'))?.value ?? 'every_order';
  const limit = Number(value('maxWaitingPerPlace') ?? 5);
  // Chosen on the public menu page, for both docks. Without a number there is nowhere to send, so
  // a table's phone then orders in the app.
  const wantsWhatsapp =
    value('tableOrdersOnWhatsapp') === true && valueOf('menu', 'whatsappTables') !== false;
  const hasNumber = String(valueOf('menu', 'whatsappNumber') ?? '').trim() !== '';
  const saved = () => settings.reload();

  if (rest === 'who') {
    return <WhoCanAccept current={who} mayChange={mayChange} onSaved={saved} />;
  }
  if (rest === 'check') {
    return <StaffCheck current={check} mayChange={mayChange} onSaved={saved} />;
  }
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header title="QR ordering" />
      <Stale error={error ?? settings.error} />
      <a
        href="#/d/menu/public"
        className="flex min-h-touch items-center gap-3 rounded-md border border-outline-variant bg-surface-bright px-3 py-2"
      >
        <span className="min-w-0 grow">
          <span className="block text-label-lg">Table orders go to</span>
          <span className="block">{wantsWhatsapp && hasNumber ? 'WhatsApp' : 'The app'}</span>
          {wantsWhatsapp && !hasNumber && (
            <span className="block text-error">
              You chose WhatsApp, but no number is saved. Add the number.
            </span>
          )}
        </span>
        <ChevronRight aria-hidden className="size-5 shrink-0" />
      </a>
      <ServiceRows
        service={service}
        mayChange={mayChange}
        onWhatsapp={wantsWhatsapp && hasNumber}
        reload={reload}
      >
        <li>
          <Choice
            title="Staff check"
            value={CHECK.find((c) => c.value === check)?.label ?? ''}
            disabled={!mayChange}
            onClick={() => (window.location.hash = `${SETTINGS_HREF}/check`)}
          />
        </li>
        <li>
          <Choice
            title="Who can accept"
            value={WHO.find((w) => w.value === who)?.label ?? ''}
            disabled={!mayChange}
            onClick={() => (window.location.hash = `${SETTINGS_HREF}/who`)}
          />
        </li>
        <li>
          <Choice
            title="Waiting orders allowed at one place"
            value={String(limit)}
            disabled={!mayChange}
            onClick={() => setLimiting(true)}
          />
        </li>
      </ServiceRows>
      <ChangeCount />
      {limiting && <Limit current={limit} onClose={() => setLimiting(false)} onSaved={saved} />}
    </div>
  );
}

/** How changes to guests' orders were agreed, so that "at the table" does not become a habit. */
function ChangeCount() {
  const { data } = useServer<{
    agreedOnPhone: number;
    confirmedAtTable: number;
    declined: number;
  }>(`${QR_PATH}/changes/summary?days=30`);
  if (!data) return null;
  return (
    <section
      aria-label="Changes to orders"
      className="rounded-md border border-outline-variant bg-surface-bright px-3 py-2"
    >
      <h3 className="text-label-lg">Changes to orders, last 30 days</h3>
      <dl className="flex flex-col gap-1 pt-1">
        {(
          [
            ['Guests said OK on their phone', data.agreedOnPhone],
            ['Confirmed at table by staff', data.confirmedAtTable],
            ['Guests said no', data.declined],
          ] as const
        ).map(([label, count]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt>{label}</dt>
            <dd className="font-semibold">{count}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Limit({
  current,
  onClose,
  onSaved,
}: {
  current: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [typed, setTyped] = useState(String(current));
  const { run, busy } = useAction(onSaved);
  const count = Number(typed);
  const valid = Number.isInteger(count) && count >= 1 && count <= 50;
  return (
    <Sheet open onClose={onClose} title="Waiting orders allowed at one place">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => patch({ maxWaitingPerPlace: count })).then((ok) => ok && onClose());
        }}
      >
        <Field
          label="Orders"
          type="number"
          inputMode="numeric"
          value={typed}
          hint="A table cannot send more until staff answer."
          error={valid ? undefined : 'From 1 to 50.'}
          onChange={(e) => setTyped(e.target.value)}
        />
        <Button type="submit" busy={busy} disabled={!valid}>
          Save
        </Button>
      </form>
    </Sheet>
  );
}

function Radio({
  name,
  label,
  checked,
  disabled,
  onPick,
  children,
}: {
  name: string;
  label: string;
  checked: boolean;
  disabled: boolean;
  onPick: () => void;
  children?: React.ReactNode;
}) {
  return (
    <li>
      <label className="flex min-h-touch cursor-pointer items-center justify-between gap-3 px-3 py-2">
        <span>{label}</span>
        <input
          type="radio"
          name={name}
          checked={checked}
          disabled={disabled}
          onChange={onPick}
          className="size-6 accent-primary"
        />
      </label>
      {children}
    </li>
  );
}

function StaffCheck({
  current,
  mayChange,
  onSaved,
}: {
  current: (typeof CHECK)[number]['value'];
  mayChange: boolean;
  onSaved: () => void;
}) {
  const [chosen, setChosen] = useState(current);
  const { run, busy } = useAction(onSaved);
  const toast = useToast();
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header back={SETTINGS_HREF} title="Staff check" />
      <Rows label="Staff check">
        {CHECK.map((c) => (
          <Radio
            key={c.value}
            name="check"
            label={c.label}
            checked={chosen === c.value}
            disabled={!mayChange}
            onPick={() => setChosen(c.value)}
          />
        ))}
      </Rows>
      <p className="text-on-surface-variant">
        {chosen === 'first_order'
          ? 'Once staff accept a visit, its later orders go straight through.'
          : 'Nothing is made until someone accepts it.'}
      </p>
      <Button
        busy={busy}
        disabled={!mayChange}
        onClick={() =>
          void run(() => patch({ acceptMode: chosen })).then((ok) => {
            if (!ok) return;
            toast('Saved');
            window.location.hash = SETTINGS_HREF;
          })
        }
      >
        Save
      </Button>
    </div>
  );
}

function WhoCanAccept({
  current,
  mayChange,
  onSaved,
}: {
  current: Who;
  mayChange: boolean;
  onSaved: () => void;
}) {
  const staff = useServer<{ staff: { id: string; name: string; role: string; active: boolean }[] }>(
    '/api/staff',
  );
  const chosenNow = useServer<{ superWaiters: { staffId: string; active: boolean }[] }>(
    `${QR_PATH}/super-waiters`,
  );
  const [who, setWho] = useState<Who>(current);
  /** Only what was ticked or unticked here. */
  const [ticks, setTicks] = useState<Readonly<Record<string, boolean>>>({});
  const { run, busy } = useAction(() => {
    onSaved();
    chosenNow.reload();
  });
  const toast = useToast();

  const failed = staff.error ?? chosenNow.error;
  if (!staff.data || !chosenNow.data) {
    return (
      <div className="flex flex-col gap-3">
        <Header back={SETTINGS_HREF} title="Who can accept" />
        <Waiting
          what="the staff"
          error={failed}
          reload={() => {
            staff.reload();
            chosenNow.reload();
          }}
        />
      </div>
    );
  }
  const waiters = staff.data.staff.filter((s) => s.role === 'waiter' && s.active);
  const before = new Set(chosenNow.data.superWaiters.filter((s) => s.active).map((s) => s.staffId));
  const ticked = (id: string) => ticks[id] ?? before.has(id);

  const save = () =>
    run(async () => {
      for (const { id } of waiters) {
        if (ticked(id) === before.has(id)) continue;
        await callServer(`${QR_PATH}/super-waiters/${id}`, {
          method: 'PUT',
          body: { active: ticked(id) },
        });
      }
      await patch({ approverMode: who });
    }).then((ok) => {
      if (!ok) return;
      toast('Saved');
      window.location.hash = SETTINGS_HREF;
    });

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header back={SETTINGS_HREF} title="Who can accept" />
      <Rows label="Who can accept">
        {WHO.map((w) => (
          <Radio
            key={w.value}
            name="who"
            label={w.label}
            checked={who === w.value}
            disabled={!mayChange}
            onPick={() => setWho(w.value)}
          >
            {w.value === 'super_waiters' && who === 'super_waiters' && (
              <div className="border-t border-outline-variant py-1 pr-3 pl-8">
                {waiters.length === 0 && (
                  <p className="py-2 text-on-surface-variant">Add waiters under Staff first.</p>
                )}
                {waiters.map((s) => (
                  <Checkbox
                    key={s.id}
                    label={s.name}
                    checked={ticked(s.id)}
                    disabled={!mayChange}
                    onChange={(on) => setTicks((t) => ({ ...t, [s.id]: on }))}
                  />
                ))}
              </div>
            )}
          </Radio>
        ))}
      </Rows>
      <p className="text-on-surface-variant">
        Managers and the owner can always accept
        {who === 'reception_or_manager' ? '. Reception means cashiers.' : '.'}
      </p>
      <Button busy={busy} disabled={!mayChange} onClick={() => void save()}>
        Save
      </Button>
    </div>
  );
}
