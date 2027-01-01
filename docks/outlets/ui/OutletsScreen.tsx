import { useServer, useSignedIn, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Field, PageHeader, Sheet, useToast } from '@flicker/ui';
import { useState, type ReactNode } from 'react';
import type { OutletView } from '../figures';
import {
  LIST,
  Line,
  NeedsInternet,
  PAGE,
  Problem,
  problemText,
  useSend,
  useWork,
  Waiting,
} from './common';
import {
  dateText,
  LIST_HREF,
  outletHref,
  OUTLETS_PATH,
  pricesHref,
  refusalOf,
  type Outlets,
  type Refusal,
} from './model';
import { AllPage } from './AllPage';
import { PricesPage } from './PricesPage';

const many = (count: number, one: string, more: string) =>
  count === 0 ? undefined : `${count} ${count === 1 ? one : more}`;

/** The list, an outlet, its prices, and one price for all. A manager of one outlet gets that one. */
export default function OutletsScreen({ canChange, rest }: ScreenProps) {
  const { can, isOn } = useSignedIn();
  const [id = '', page = '', targetId = ''] = rest.split('/');
  const { data, error, reload } = useServer<Outlets>(OUTLETS_PATH, { live: true });
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Outlets" {...(id === '' ? {} : { back: LIST_HREF })} />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  const { outlets } = data;
  const manages = can('outlets.manage');
  const only = !manages && outlets.length === 1 ? outlets[0] : undefined;
  const outlet = outlets.find((o) => o.id === id) ?? (id === '' ? only : undefined);
  if (outlet === undefined) {
    return (
      <List
        outlets={outlets}
        lost={id !== ''}
        canAdd={canChange && manages}
        onChanged={() => reload()}
      />
    );
  }
  const open = canChange && outlet.closedAt === null && isOn('menu');
  if (page === 'prices') return <PricesPage outlet={outlet} canChange={open} />;
  if (page === 'all' && can('menu.manage')) {
    return <AllPage key={targetId} from={outlet.id} targetId={targetId} canChange={open} />;
  }
  return (
    <One
      key={outlet.id}
      outlet={outlet}
      isOnly={only !== undefined}
      canChange={canChange && manages}
      hasMenu={isOn('menu')}
      onChanged={() => reload()}
    />
  );
}

function List({
  outlets,
  lost,
  canAdd,
  onChanged,
}: {
  outlets: readonly OutletView[];
  lost: boolean;
  canAdd: boolean;
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const row = (o: OutletView) => (
    <Line
      key={o.id}
      href={outletHref(o.id)}
      name={o.name}
      under={
        o.closedAt === null
          ? (many(o.devices, 'device', 'devices') ?? 'No device yet')
          : `Closed on ${dateText(o.closedAt)}`
      }
    />
  );
  const open = outlets.filter((o) => o.closedAt === null);
  const closed = outlets.filter((o) => o.closedAt !== null);
  return (
    <div className={PAGE}>
      <PageHeader title="Outlets" {...(lost ? { back: LIST_HREF } : {})} />
      {lost && <Problem text="This outlet is not there. Choose one from the list." />}
      <ul aria-label="Outlets" className={LIST}>
        {open.map(row)}
      </ul>
      {canAdd && (
        <div>
          <Button onClick={() => setAdding(true)}>Add an outlet</Button>
        </div>
      )}
      {closed.length > 0 && (
        <section aria-label="Closed" className="flex flex-col gap-2">
          <h2 className="text-title">Closed</h2>
          <ul className={LIST}>{closed.map(row)}</ul>
        </section>
      )}
      <NameSheet
        open={adding}
        title="Add an outlet"
        action="Add outlet"
        was=""
        path=""
        hint="Such as the area it is in"
        onClose={() => setAdding(false)}
        onSaved={onChanged}
      >
        It gets the same menu, people and customers. Its tables, orders and bills are its own.
      </NameSheet>
    </div>
  );
}

/** Adding and renaming are the same question. */
function NameSheet({
  open,
  title,
  action,
  was,
  path,
  hint,
  children,
  onClose,
  onSaved,
}: {
  open: boolean;
  title: string;
  action: string;
  was: string;
  /** Empty for a new one. */
  path: string;
  hint?: string;
  children?: ReactNode;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const send = useSend();
  const { run, busy } = useWork();
  const [typed, setTyped] = useState<string>();
  const [newId, setNewId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  const name = (typed ?? was).trim();
  const close = () => {
    setTyped(undefined);
    setProblem(undefined);
    onClose();
  };
  const save = () => {
    if (name === '') return setProblem('Type a name.');
    setProblem(undefined);
    void run(
      async () => {
        if (path === '') await send(path, { id: newId, name });
        else await send(path, { name }, 'PATCH');
        setNewId(crypto.randomUUID());
        close();
        onSaved();
        toast(path === '' ? `${name} is added` : 'Saved');
      },
      (error) => setProblem(problemText(error)),
    );
  };
  return (
    <Sheet open={open} title={title} onClose={close}>
      {children !== undefined && <p className="text-on-surface-variant">{children}</p>}
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Field
          label="Name"
          maxLength={60}
          autoComplete="off"
          value={typed ?? was}
          error={problem}
          onChange={(e) => {
            setTyped(e.target.value);
            setProblem(undefined);
          }}
          {...(hint === undefined ? {} : { hint })}
        />
        <Button type="submit" busy={busy} block>
          {action}
        </Button>
      </form>
    </Sheet>
  );
}

function One({
  outlet,
  isOnly,
  canChange,
  hasMenu,
  onChanged,
}: {
  outlet: OutletView;
  /** There is no list to go back to. */
  isOnly: boolean;
  canChange: boolean;
  hasMenu: boolean;
  onChanged: () => void;
}) {
  const toast = useToast();
  const send = useSend();
  const { run, busy } = useWork();
  const [doing, setDoing] = useState<'rename' | 'close'>();
  const [refused, setRefused] = useState<Refusal>();
  const closed = outlet.closedAt !== null;
  const change = (what: 'close' | 'reopen') =>
    run(
      async () => {
        await send(`/${outlet.id}/${what}`, {});
        setDoing(undefined);
        onChanged();
        toast(what === 'close' ? `${outlet.name} is closed` : `${outlet.name} is open again`);
      },
      (error) => {
        setDoing(undefined);
        const refusal = refusalOf(error);
        if (refusal?.reason === 'still_open' || refusal?.reason === 'devices_there') {
          setRefused(refusal);
        } else toast(problemText(error), { failed: true });
      },
    );
  return (
    <div className={PAGE}>
      <PageHeader title={outlet.name} {...(isOnly ? {} : { back: LIST_HREF })} />
      {closed && (
        <p className="text-on-surface-variant">
          Closed on {dateText(outlet.closedAt)}. Its bills and records stay.
        </p>
      )}
      <ul aria-label="About this outlet" className={LIST}>
        {hasMenu && !closed && <Line href={pricesHref(outlet.id)} name="Prices and dishes" />}
        <Line
          name="Devices"
          end={outlet.devices}
          {...(canChange ? { href: '#/settings/devices' } : {})}
        />
        <Line
          name="People who work only here"
          end={outlet.people}
          {...(canChange ? { href: '#/settings/staff' } : {})}
        />
        <Line name="Added" end={<span className="font-normal">{dateText(outlet.openedAt)}</span>} />
      </ul>
      {canChange && (
        <div className="flex flex-wrap gap-2">
          {closed ? (
            <Button busy={busy} onClick={() => void change('reopen')}>
              Open again
            </Button>
          ) : (
            <>
              <Button look="secondary" onClick={() => setDoing('rename')}>
                Rename
              </Button>
              <Button look="secondary" onClick={() => setDoing('close')}>
                Close outlet
              </Button>
            </>
          )}
        </div>
      )}
      <NeedsInternet />
      <NameSheet
        open={doing === 'rename'}
        title="Rename outlet"
        action="Save"
        was={outlet.name}
        path={`/${outlet.id}`}
        onClose={() => setDoing(undefined)}
        onSaved={onChanged}
      />
      <Dialog
        open={doing === 'close'}
        title={`Close ${outlet.name}?`}
        onClose={() => setDoing(undefined)}
        actions={
          <>
            <Button look="secondary" onClick={() => setDoing(undefined)}>
              Keep open
            </Button>
            <Button look="danger" busy={busy} onClick={() => void change('close')}>
              Close outlet
            </Button>
          </>
        }
      >
        <p>
          Nobody can order or pay there any more, and its QR codes stop working. Nothing is deleted,
          and you can open it again.
        </p>
      </Dialog>
      <Dialog
        open={refused !== undefined}
        title="Not closed yet"
        onClose={() => setRefused(undefined)}
        actions={
          <>
            {refused?.reason === 'devices_there' && (
              <a
                href="#/settings/devices"
                className="inline-flex min-h-touch items-center rounded bg-surface-high px-4 text-label-lg"
              >
                Go to Devices
              </a>
            )}
            <Button onClick={() => setRefused(undefined)}>OK</Button>
          </>
        }
      >
        {refused && <WhyNot refusal={refused} />}
      </Dialog>
    </div>
  );
}

function WhyNot({ refusal: { open = [], devices = [] } }: { refusal: Refusal }) {
  if (devices.length > 0) {
    return (
      <>
        <p>Remove its devices first. One of them may still hold orders that were not sent.</p>
        <ul className="list-disc pl-5">
          {devices.map((name, i) => (
            <li key={`${i} ${name}`}>{name}</li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <>
      <p>There is work left there. Finish it first.</p>
      <ul className="flex flex-col gap-2">
        {open.map(({ dockId, name, total, items }) => (
          <li key={dockId}>
            <span className="block text-label-lg">
              {name}, {total} open
            </span>
            {items.join(', ')}
            {total > items.length && items.length > 0 && ' and more'}
          </li>
        ))}
      </ul>
    </>
  );
}
