import { Button, TextArea } from '@flicker/ui';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { Header, useSave } from '../floor/common';
import { FLOOR_HREF, tableNames, type Sitting } from '../floor/model';
import { KINDS } from './model';

export function ReportProblem({
  party,
  online,
  reload,
}: {
  party: Sitting;
  online: boolean;
  reload: () => void;
}) {
  const { save, busy } = useSave(reload);
  const [kind, setKind] = useState<string>();
  const [note, setNote] = useState('');
  const back = `${FLOOR_HREF}/table/${party.sittingId}`;

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const saved = await save({
          path: `/sittings/${party.sittingId}/issues`,
          body: { kind, note: note.trim() === '' ? null : note },
          withId: true,
        });
        if (saved !== undefined) window.location.hash = back;
      }}
    >
      <Header back={back} title={`Problem · ${tableNames(party)}`} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-label">What is wrong?</legend>
        {KINDS.map((k) => (
          <label
            key={k.value}
            className="flex min-h-touch items-center gap-3 rounded-md border border-outline-variant bg-surface-bright p-3 has-checked:border-primary has-checked:bg-primary-container has-checked:text-on-primary-container"
          >
            <input
              type="radio"
              name="kind"
              className="size-5 accent-primary"
              checked={kind === k.value}
              onChange={() => setKind(k.value)}
            />
            <span className="text-label-lg">{k.label}</span>
          </label>
        ))}
      </fieldset>
      <TextArea
        label="Note (optional)"
        maxLength={300}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <Button
        type="submit"
        block
        busy={busy}
        disabled={!online || kind === undefined}
        icon={<Send aria-hidden className="size-5" />}
      >
        Report problem
      </Button>
    </form>
  );
}
