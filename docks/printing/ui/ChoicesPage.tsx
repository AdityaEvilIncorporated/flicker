import { callServer, useOnline, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, PageHeader, TextArea, useToast } from '@flicker/ui';
import { useEffect, useRef, useState } from 'react';
import { readLogo } from '../slips';
import { Hint, OfflineNote, Page, Pick, problemText, useWork, Waiting } from './common';
import { fromBase64, pictureToPbm } from './logo';
import { PRINTERS, PRINTING_PATH, type Settings } from './model';
import { drawLogo } from './paper';

type Wish = Settings['bills'];
const WISHES: readonly (readonly [Wish, string])[] = [
  ['always', 'Always'],
  ['ask', 'Ask'],
  ['never', 'Never'],
];

export function ChoicesPage({ canChange }: { canChange: boolean }) {
  const { data, error, reload } = useServer<{ settings: Settings }>(`${PRINTING_PATH}/settings`);
  return (
    <Page>
      <PageHeader back={PRINTERS} title="What prints" />
      <OfflineNote />
      {data ? (
        <Choices settings={data.settings} canChange={canChange} reload={() => reload()} />
      ) : (
        <Waiting error={error} reload={() => reload()} />
      )}
    </Page>
  );
}

function Choices({
  settings,
  canChange,
  reload,
}: {
  settings: Settings;
  canChange: boolean;
  reload: () => void;
}) {
  const online = useOnline();
  const toast = useToast();
  const { isOn } = useSignedIn();
  const { run, busy } = useWork();
  const [bills, setBills] = useState(settings.bills);
  const [kitchen, setKitchen] = useState(settings.kitchen);
  const [footer, setFooter] = useState(settings.footer ?? '');
  const off = !online || !canChange || busy;

  const save = () =>
    run(async () => {
      await callServer(`${PRINTING_PATH}/settings`, {
        method: 'PUT',
        body: { bills, kitchen, footer: footer.trim() || null },
      });
      toast('Saved.');
      reload();
    });

  return (
    <>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Pick label="Bills" value={bills} options={WISHES} disabled={off} onChange={setBills} />
        <Pick
          label="Kitchen slips"
          value={kitchen}
          options={WISHES}
          disabled={off}
          onChange={setKitchen}
        />
        {isOn('kitchen') && kitchen !== 'never' && (
          <Hint>
            Only for stations with “Printed slip” on.{' '}
            <a href="#/d/kitchen/stations" className="text-primary underline">
              Kitchen stations
            </a>
          </Hint>
        )}
        <TextArea
          label="Words at the end of a bill"
          hint="In English letters. Most receipt printers know no others."
          maxLength={300}
          value={footer}
          disabled={off}
          onChange={(e) => setFooter(e.target.value)}
        />
        {canChange && (
          <Button type="submit" busy={busy} disabled={off}>
            Save
          </Button>
        )}
      </form>
      <LogoField hasLogo={settings.logoId !== null} off={off} reload={reload} />
    </>
  );
}

function LogoField({
  hasLogo,
  off,
  reload,
}: {
  hasLogo: boolean;
  off: boolean;
  reload: () => void;
}) {
  const { data, reload: loadAgain } = useServer<{ pbm: string | null }>(`${PRINTING_PATH}/logo`);
  const { run, busy } = useWork();
  const [problem, setProblem] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const shown = useRef<HTMLDivElement>(null);
  const pbm = data?.pbm ?? null;
  useEffect(() => {
    const logo = pbm === null ? undefined : readLogo(fromBase64(pbm));
    shown.current?.replaceChildren(...(logo ? [drawLogo(logo)] : []));
  }, [pbm]);

  const put = (make: () => Promise<string | null>) =>
    run(async () => {
      setProblem(undefined);
      let next: string | null;
      try {
        next = await make();
      } catch {
        return setProblem('This file is not a picture that can be read. Try a PNG or JPG.');
      }
      try {
        await callServer(`${PRINTING_PATH}/logo`, { method: 'PUT', body: { pbm: next } });
      } catch (error) {
        return setProblem(problemText(error));
      }
      loadAgain();
      reload();
    });

  return (
    <section aria-labelledby="logo" className="flex flex-col gap-2">
      <h2 id="logo" className="text-title">
        Logo on bills
      </h2>
      <div
        ref={shown}
        role="img"
        aria-label="Your logo as it prints"
        hidden={pbm === null}
        className="rounded-md border border-outline-variant bg-white p-3 [&_canvas]:mx-auto [&_canvas]:max-w-full"
      />
      <input
        ref={input}
        type="file"
        accept="image/*"
        aria-label="Picture for the logo"
        className="hidden"
        onChange={(e) => {
          const [file] = e.target.files ?? [];
          e.target.value = '';
          if (file) void put(() => pictureToPbm(file));
        }}
      />
      <div className="flex gap-2">
        <Button look="secondary" busy={busy} disabled={off} onClick={() => input.current?.click()}>
          {hasLogo ? 'Change logo' : 'Add a logo'}
        </Button>
        {hasLogo && (
          <Button
            look="secondary"
            disabled={off || busy}
            onClick={() => void put(async () => null)}
          >
            Remove
          </Button>
        )}
      </div>
      <Hint>It prints in black and white, so a simple dark picture is best.</Hint>
      {problem && (
        <p role="alert" className="text-error">
          {problem}
        </p>
      )}
    </section>
  );
}
