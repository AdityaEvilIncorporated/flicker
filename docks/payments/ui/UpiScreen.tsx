import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Field, PageHeader, useToast } from '@flicker/ui';
import { useState } from 'react';
import { Hint, useWork, Waiting } from './common';
import { PAYMENTS_PATH } from './model';

const UPI = /^[A-Za-z0-9._-]{2,255}@[A-Za-z][A-Za-z0-9.-]{1,63}$/;

export default function UpiScreen({ canChange }: ScreenProps) {
  const { data, error, reload } = useServer<{ upiId: string | null }>(`${PAYMENTS_PATH}/settings`);
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <PageHeader title="UPI code" />
      {data ? (
        <Form key={data.upiId} upiId={data.upiId} canChange={canChange} reload={() => reload()} />
      ) : (
        <Waiting error={error} reload={() => reload()} />
      )}
    </div>
  );
}

function Form({
  upiId,
  canChange,
  reload,
}: {
  upiId: string | null;
  canChange: boolean;
  reload: () => void;
}) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const [text, setText] = useState(upiId ?? '');
  const now = text.trim();
  const wrong = now !== '' && !UPI.test(now);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (wrong) return;
        void run(async () => {
          const body = { upiId: now === '' ? null : now };
          await callServer(`${PAYMENTS_PATH}/settings`, { method: 'POST', body });
          toast('Saved');
          reload();
        });
      }}
    >
      <Hint>
        Guests scan a code with the amount already in it. The money goes straight to this UPI ID.
      </Hint>
      <Field
        label="Your UPI ID"
        hint="Such as mycafe@okbank. Leave it empty to show no code."
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={320}
        value={text}
        disabled={!canChange || !online}
        error={wrong ? 'A UPI ID looks like mycafe@okbank' : undefined}
        onChange={(e) => setText(e.target.value)}
      />
      {canChange && (
        <Button type="submit" busy={busy} disabled={!online || wrong || now === (upiId ?? '')}>
          Save
        </Button>
      )}
      {!online && <Hint>Changing this needs the internet.</Hint>}
    </form>
  );
}
