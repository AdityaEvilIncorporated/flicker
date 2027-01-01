import { callServer, useServer, type ScreenProps, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Empty, PageHeader, QrDisplay, Toggle } from '@flicker/ui';
import { Printer } from 'lucide-react';
import { Hint, LIST, PAGE, post, SECOND, useWork, Waiting } from './common';
import { dateText, STAFF_PATH } from './model';
import { codeLink } from './scanned';

const HREF = '#/d/staff/check-in';

interface Points {
  readonly points: readonly {
    readonly id: string;
    readonly name: string;
    readonly isOn: boolean;
  }[];
  readonly printedCode: boolean;
}

/** The devices that stand in the restaurant. Staff scan their screen, or enter a PIN on them. */
export default function PointsScreen({ canChange, rest }: ScreenProps) {
  return rest === 'print' ? <Printed /> : <Choose canChange={canChange} />;
}

function Choose({ canChange }: { canChange: boolean }) {
  const { can } = useSignedIn();
  const { data, error, reload } = useServer<Points>(`${STAFF_PATH}/points`, {
    live: { settings: true },
  });
  const { run, busy } = useWork();
  return (
    <div className={PAGE}>
      <PageHeader title="Check-in devices" />
      <Hint>
        Choose the devices that stay in the restaurant. While locked they show a code that changes
        every 30 seconds. Staff scan it with their own phone, or enter their PIN there.
      </Hint>
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        <>
          {data.points.length === 0 ? (
            <Empty title="No devices yet">Set one up in Devices first.</Empty>
          ) : (
            <ul className={`${LIST} *:px-4 *:py-1`} aria-label="Devices">
              {data.points.map((one) => (
                <li key={one.id}>
                  <Toggle
                    label={one.name}
                    checked={one.isOn}
                    disabled={!canChange || busy}
                    onChange={(isOn) =>
                      void run(async () => {
                        await post(`/points/${one.id}`, crypto.randomUUID(), { isOn });
                        reload();
                      })
                    }
                  />
                </li>
              ))}
            </ul>
          )}
          <section aria-label="Printed code" className="panel flex flex-col items-start gap-3 p-4">
            <Toggle
              className="w-full"
              label="Also take a printed code"
              hint="For a day without a screen. It works all day, so somebody could send a photo of it."
              checked={data.printedCode}
              disabled={!canChange || busy || !can('docks.manage')}
              onChange={(printedCode) =>
                void run(async () => {
                  await callServer('/api/settings/staff', {
                    ...{ method: 'PATCH', body: { printedCode } },
                  });
                  reload();
                })
              }
            />
            {data.printedCode && (
              <a href={`${HREF}/print`} className={SECOND}>
                Print today’s code
              </a>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function Printed() {
  const { data, error, reload } = useServer<{
    day: string;
    codes: { name: string; code: string }[];
  }>(`${STAFF_PATH}/printed`);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Printed code" back={HREF}>
        <Button
          icon={<Printer aria-hidden className="size-5" />}
          disabled={!data}
          onClick={() => window.print()}
        >
          Print
        </Button>
      </PageHeader>
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        data.codes.map((one) => (
          <section
            key={one.code}
            aria-label={one.name}
            className="mx-auto flex w-full max-w-sm break-after-page flex-col items-center gap-3 rounded bg-white p-6 text-center text-black last:break-after-auto lg:mx-0 print:max-w-none print:pt-[30mm] [&_figure]:border-0"
          >
            <h2 className="text-headline">Scan to check in or out</h2>
            <QrDisplay value={codeLink(one.code)} label="Code to check in or out" />
            <p className="text-title">{one.name}</p>
            <p>Only on {dateText(data.day)}</p>
          </section>
        ))
      )}
    </div>
  );
}
