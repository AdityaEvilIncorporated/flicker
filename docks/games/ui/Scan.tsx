import { CodeCamera } from '@flicker/dock-sdk/counter';
import { Button, Field } from '@flicker/ui';
import { useState } from 'react';
import { readAddress, readTyped, type Scanned } from './model';

/** The camera, or the code under the picture typed by hand: not every till has a camera. */
export function Scan({
  what,
  label,
  busy = false,
  onRead,
}: {
  what: readonly Scanned['kind'][];
  label: string;
  busy?: boolean;
  onRead: (scanned: Scanned) => void;
}) {
  const [camera, setCamera] = useState(false);
  const [text, setText] = useState('');
  const typed = readTyped(text);
  const read = (found: string) => {
    const scanned = readAddress(found);
    return scanned !== undefined && what.includes(scanned.kind) ? scanned : undefined;
  };
  return (
    <div className="flex flex-col gap-3">
      {camera && (
        <CodeCamera
          read={read}
          onRead={(scanned) => {
            setCamera(false);
            onRead(scanned);
          }}
        />
      )}
      <Button look="secondary" disabled={busy} onClick={() => setCamera(!camera)}>
        {camera ? 'Close the camera' : label}
      </Button>
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed) onRead(typed);
        }}
      >
        <Field
          className="grow"
          label="Or type the code under it"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={24}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" look="secondary" busy={busy} disabled={!typed}>
          Use
        </Button>
      </form>
    </div>
  );
}
