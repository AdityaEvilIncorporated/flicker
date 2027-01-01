import { callServer, ROLES, useServer, type Role } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, Chip, cx, Field, Select, Sheet, useToast } from '@flicker/ui';
import { UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { Person } from '../session';
import { Failure, LIST, Page, ROW, RowText, useSend, Waiting } from './parts';
import { canManageRole, ROLE_NAMES } from './roles';

interface Member {
  id: string;
  name: string;
  role: Role;
  active: boolean;
}

export function StaffRoles({ person }: { person: Person }) {
  const { data, error, reload } = useServer<{ staff: Member[] }>('/api/staff');
  const [filter, setFilter] = useState<Role>();
  // A member to change, or `new` with the id it will be saved under, so a double tap adds one.
  const [open, setOpen] = useState<Member | { id: string; new: true }>();
  const staff = data?.staff;
  const shown = staff?.filter((m) => !filter || m.role === filter);
  const roles = ROLES.filter((r) => staff?.some((m) => m.role === r));
  const shownRoles = filter && !roles.includes(filter) ? [...roles, filter] : roles;
  const empty = staff !== undefined && staff.length === 0;

  return (
    <Page title="Staff and roles">
      <Button
        icon={<UserPlus aria-hidden className="size-5" />}
        onClick={() => setOpen({ id: crypto.randomUUID(), new: true })}
      >
        {empty ? 'Add yourself' : 'Add person'}
      </Button>
      {!shown ? (
        <Waiting error={error} retry={reload} />
      ) : (
        <>
          {(shownRoles.length > 1 || filter !== undefined) && (
            <div role="group" aria-label="Role" className="flex flex-wrap gap-2">
              {[undefined, ...shownRoles].map((r) => (
                <button
                  key={r ?? 'all'}
                  type="button"
                  aria-pressed={filter === r}
                  onClick={() => setFilter(r)}
                  className={cx(
                    'min-h-touch rounded-md border px-3 text-label-lg',
                    filter === r
                      ? 'border-transparent bg-inverse-surface text-inverse-on-surface'
                      : 'border-transparent bg-surface-high',
                  )}
                >
                  {r ? ROLE_NAMES[r] : 'All'}
                </button>
              ))}
            </div>
          )}
          {shown.length === 0 &&
            (empty ? (
              <p className="text-body-lg text-on-surface-variant">
                No one yet. Start with yourself, as the owner. Then add your waiters and kitchen.
              </p>
            ) : (
              <div className="flex flex-col items-start gap-2">
                <p>No one has this role.</p>
                <Button look="secondary" onClick={() => setFilter(undefined)}>
                  Show all
                </Button>
              </div>
            ))}
          <ul aria-label="Staff" className={cx(LIST, shown.length === 0 && 'hidden')}>
            {shown.map((m) => {
              const text = <RowText title={m.name} note={ROLE_NAMES[m.role]} />;
              const status = !m.active && <Chip status="offline" label="Paused" />;
              return (
                <li key={m.id}>
                  {canManageRole(person.role, m.role) ? (
                    <button type="button" className={ROW} onClick={() => setOpen(m)}>
                      {text}
                      {status}
                    </button>
                  ) : (
                    <div className={ROW}>
                      {text}
                      {status}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      <Sheet
        open={open !== undefined}
        onClose={() => setOpen(undefined)}
        title={open && !('new' in open) ? 'Change person' : 'Add person'}
      >
        {open && (
          <MemberForm
            key={open.id}
            member={open}
            actor={person.role}
            onSaved={() => {
              setOpen(undefined);
              reload();
            }}
          />
        )}
      </Sheet>
    </Page>
  );
}

function MemberForm({
  member,
  actor,
  onSaved,
}: {
  member: Member | { id: string; new: true };
  actor: Role;
  onSaved: () => void;
}) {
  const existing = 'new' in member ? undefined : member;
  const allowed = ROLES.filter((r) => canManageRole(actor, r));
  const [name, setName] = useState(existing?.name ?? '');
  const [role, setRole] = useState<Role>(existing?.role ?? 'waiter');
  const [pin, setPin] = useState('');
  const [active, setActive] = useState(existing?.active ?? true);
  const { busy, error, send } = useSend();
  const toast = useToast();

  const save = (event: FormEvent) => {
    event.preventDefault();
    void send(async () => {
      if (existing) {
        await callServer(`/api/staff/${existing.id}`, {
          method: 'PATCH',
          body: { name, role, active, ...(pin ? { pin } : {}) },
        });
      } else {
        await callServer('/api/staff', {
          method: 'POST',
          body: { id: member.id, name, role, pin },
        });
      }
      toast('Saved');
      onSaved();
    });
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <Field
        label="Name"
        required
        maxLength={60}
        autoComplete="off"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Select
        label="Role"
        value={role}
        options={allowed.map((r) => ({ value: r, label: ROLE_NAMES[r] }))}
        onChange={setRole}
      />
      <Field
        label={existing ? 'New PIN (leave empty to keep)' : '4-digit PIN'}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        pattern="[0-9]{4}"
        maxLength={4}
        required={!existing}
        value={pin}
        onChange={(e) => setPin(e.target.value)}
      />
      {existing && <Checkbox label="Can sign in" checked={active} onChange={setActive} />}
      <Failure>{error}</Failure>
      <Button type="submit" block busy={busy}>
        Save
      </Button>
    </form>
  );
}
