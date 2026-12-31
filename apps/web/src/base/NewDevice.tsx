import { useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, Field, Select } from '@flicker/ui';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Failure, useSend, Waiting } from './parts';
import { isCode } from './sign-in';

/** Offered where there is a kitchen board to show. */
export function KitchenScreenMark({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { isOn } = useSignedIn();
  if (!isOn('kitchen') && !checked) return null;
  return (
    <Checkbox
      label="Kitchen screen"
      hint="Anyone near it can read the open tickets while it is locked. Changes ask for a PIN."
      checked={checked}
      onChange={onChange}
    />
  );
}

export interface NamedDevice {
  readonly name: string;
  readonly outletId: string;
  readonly kitchenScreen: boolean;
}

const SUGGESTED = ['Counter', 'Waiter phone', 'Kitchen screen'];

/** "Waiter phone", then "Waiter phone 2" and so on: no two devices in use share a name. */
function freeName(wanted: string, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  let name = wanted;
  for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${wanted} ${n}`;
  return name;
}

/** What an owner says about a new device: its name, its outlet, and whether it is a kitchen screen. */
export function NewDevice({
  action,
  taken = [],
  onSave,
  children,
}: {
  action: string;
  taken?: readonly string[];
  onSave: (device: NamedDevice) => Promise<unknown>;
  children?: ReactNode;
}) {
  const { data, error, reload } = useServer<{ outlets: { id: string; name: string }[] }>(
    '/api/outlets',
  );
  const [name, setName] = useState('');
  const [kitchenScreen, setKitchenScreen] = useState(false);
  const [chosen, setOutlet] = useState<string>();
  const sending = useSend();
  const outlets = data?.outlets;
  if (!outlets) return <Waiting error={error} retry={reload} />;
  const outletId = chosen ?? outlets[0]?.id;

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (outletId === undefined) return;
    void sending.send(async () => {
      try {
        await onSave({ name, outletId, kitchenScreen });
      } catch (caught) {
        if (!isCode(caught, 'CONFLICT')) throw caught;
        sending.setError('Another device has this name. Choose a different one.');
      }
    });
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      {children}
      <Field
        label="Device name"
        required
        maxLength={60}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        {SUGGESTED.map((s) => freeName(s, taken)).map((s) => (
          <Button key={s} look="secondary" onClick={() => setName(s)}>
            {s}
          </Button>
        ))}
      </div>
      <KitchenScreenMark checked={kitchenScreen} onChange={setKitchenScreen} />
      {outlets.length > 1 && (
        <Select
          label="Outlet"
          value={outletId ?? ''}
          options={outlets.map((o) => ({ value: o.id, label: o.name }))}
          onChange={setOutlet}
        />
      )}
      {outlets.length === 0 && <p>This restaurant has no outlet yet.</p>}
      <Failure>{sending.error}</Failure>
      <Button type="submit" block busy={sending.busy} disabled={!outletId}>
        {action}
      </Button>
    </form>
  );
}
