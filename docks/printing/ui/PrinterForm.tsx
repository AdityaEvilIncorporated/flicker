import { callServer, leaveTo, replacePage, useOnline, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Field, PageHeader, useToast } from '@flicker/ui';
import { useState } from 'react';
import { Hint, OfflineNote, Page, Pick, useWork } from './common';
import { canReach, isWindows, pickPrinter, usualReach } from './connect';
import { setLink, useLinks } from './links';
import { PRINTERS, PRINTING_PATH, type Printer, type Purpose, type Reach } from './model';
import { useTest } from './TestPage';

const REACHES = [
  ['usb', 'USB cable'],
  ['bluetooth', 'Bluetooth'],
  ['system', 'This device’s print window'],
] as const;
const ABOUT: Readonly<Record<Reach, string>> = {
  usb: 'Prints by itself, from Chrome or Edge on Android, Mac, Linux or a Chromebook.',
  bluetooth: 'Prints by itself, from Chrome or Edge. Some small printers cannot do this.',
  system:
    'Works with any printer that this device can print to. The window opens for each slip, and you tap Print.',
};
const forPurpose: readonly (readonly [Purpose, string])[] = [
  ['both', 'Both'],
  ['bills', 'Bills'],
  ['kitchen', 'Kitchen'],
];

/** A new printer, or a change to one. */
export function PrinterForm({
  printer,
  canChange = true,
}: {
  printer?: Printer;
  canChange?: boolean;
}) {
  const online = useOnline();
  const toast = useToast();
  const { person } = useSignedIn();
  const links = useLinks();
  const { run, busy } = useWork();
  const test = useTest();
  const [id] = useState(() => printer?.id ?? crypto.randomUUID());
  const [name, setName] = useState(printer?.name ?? '');
  const [reach, setReach] = useState<Reach>(
    printer && printer.reach !== 'helper' ? printer.reach : usualReach(),
  );
  const [purpose, setPurpose] = useState<Purpose>(printer?.purpose ?? 'both');
  const [paper, setPaper] = useState<'80' | '58'>(printer?.paperMm === 58 ? '58' : '80');
  const [noneChosen, setNoneChosen] = useState(false);
  const [removing, setRemoving] = useState(false);

  const connects = person.staffId !== undefined && canReach(reach);
  const here = links[id]?.reach === reach;
  const testing = connects && !here;
  const off = !online || !canChange;

  const save = () =>
    run(async () => {
      setNoneChosen(false);
      // First, because the browser shows its list only right after a tap.
      const link = testing ? await pickPrinter(reach) : undefined;
      if (testing && !link) return setNoneChosen(true);
      const body = { name: name.trim(), reach, purpose, paperMm: Number(paper) };
      await callServer(`${PRINTING_PATH}/printers${printer ? `/${id}` : ''}`, {
        method: printer ? 'PATCH' : 'POST',
        body,
        recordId: id,
      });
      if (link) {
        setLink(id, link);
        await test.start(id, true);
        return;
      }
      if (!here) setLink(id, undefined);
      toast('Saved.');
      leaveTo(PRINTERS);
    });

  const remove = () =>
    run(async () => {
      await callServer(`${PRINTING_PATH}/printers/${id}/archive`, { method: 'POST', body: {} });
      setLink(id, undefined);
      replacePage(PRINTERS);
    });

  return (
    <Page>
      <PageHeader back={PRINTERS} title={printer ? printer.name : 'Add printer'} />
      <OfflineNote />
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field
          label="Name"
          value={name}
          required
          maxLength={60}
          autoComplete="off"
          hint="Such as Counter or Kitchen"
          disabled={off}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="flex flex-col gap-2">
          <Pick
            label="How it is connected"
            stacked
            value={reach}
            options={REACHES}
            disabled={off}
            onChange={(to) => {
              setReach(to);
              setNoneChosen(false);
            }}
          />
          <Hint>{ABOUT[reach]}</Hint>
          {reach !== 'system' && isWindows() && (
            <p className="text-secondary">
              On Windows this rarely works. Choose “This device’s print window”.
            </p>
          )}
          {!connects && (
            <Hint>
              {person.staffId === undefined
                ? 'Save it here. Then open Printers on the device it is connected to, and tap “Use on this device”.'
                : 'This browser cannot reach it. Save it here, then open Printers in Chrome or Edge on the device it is connected to.'}
            </Hint>
          )}
        </div>
        <Pick
          label="Prints"
          value={purpose}
          options={forPurpose}
          disabled={off}
          onChange={setPurpose}
        />
        <Pick
          label="Paper width"
          value={paper}
          options={[
            ['80', '80 mm'],
            ['58', '58 mm'],
          ]}
          disabled={off}
          onChange={setPaper}
        />
        {noneChosen && (
          <p role="alert" className="text-error">
            No printer was chosen, so nothing was saved. Try again and pick it from the list.
          </p>
        )}
        {canChange && (
          <Button type="submit" busy={busy} disabled={off || name.trim() === ''}>
            {testing ? 'Save and print a test' : 'Save'}
          </Button>
        )}
      </form>
      {printer && links[id] !== undefined && (
        <Button
          look="secondary"
          onClick={() => {
            setLink(id, undefined);
            toast('This device no longer prints on it.');
            leaveTo(PRINTERS);
          }}
        >
          Stop using on this device
        </Button>
      )}
      {printer && canChange && (
        <Button look="danger" disabled={off} onClick={() => setRemoving(true)}>
          Remove printer
        </Button>
      )}
      <Dialog
        open={removing}
        onClose={() => setRemoving(false)}
        title={`Remove ${printer?.name ?? ''}?`}
        actions={
          <>
            <Button look="secondary" onClick={() => setRemoving(false)}>
              Keep it
            </Button>
            <Button look="danger" busy={busy} onClick={() => void remove()}>
              Remove
            </Button>
          </>
        }
      >
        <p>Slips that wait for it can come out of another printer.</p>
      </Dialog>
    </Page>
  );
}
