import {
  AppShell,
  Button,
  Checkbox,
  Chip,
  DietMark,
  Dialog,
  Empty,
  ErrorState,
  Field,
  Loading,
  Locked,
  OfflineBanner,
  PinPad,
  QrDisplay,
  Select,
  Sheet,
  STATUSES,
  Table,
  Tabs,
  TextArea,
  Toggle,
  useToast,
  type Status,
} from '@flicker/ui';
import { House, LayoutGrid, Plus, Settings } from 'lucide-react';
import { useState, type ReactNode } from 'react';

const ORDERS = [
  { id: '1', table: 'T4', items: 6, total: '₹2,480', status: 'billDue' as Status },
  { id: '2', table: 'T7', items: 3, total: '₹640', status: 'newOrder' as Status },
  { id: '3', table: 'Terrace 2', items: 11, total: '₹1,24,500', status: 'ready' as Status },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-heading">{title}</h2>
      {children}
    </section>
  );
}

export default function Gallery() {
  const toast = useToast();
  const [open, setOpen] = useState<'sheet' | 'dialog' | 'locked' | null>(null);
  const [pinError, setPinError] = useState<string>();
  const [ticked, setTicked] = useState(true);
  const [size, setSize] = useState<'half' | 'full'>('half');
  const close = () => setOpen(null);

  if (open === 'locked') {
    return (
      <Locked action={<Button onClick={close}>Unlock with PIN</Button>}>
        Locked after 5 minutes without use.
      </Locked>
    );
  }

  return (
    <AppShell
      title="Gallery"
      subtitle="Made-up data"
      status={<Chip status="synced" />}
      nav={[
        {
          label: 'Home',
          href: '#gallery',
          icon: <House aria-hidden className="size-5" />,
          current: true,
        },
        {
          label: 'Tables',
          href: '#gallery/tables',
          icon: <LayoutGrid aria-hidden className="size-5" />,
        },
        {
          label: 'Settings',
          href: '#gallery/settings',
          icon: <Settings aria-hidden className="size-5" />,
        },
      ]}
    >
      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-2">
        <Section title="Buttons">
          <Button block icon={<Plus aria-hidden className="size-5" />}>
            Add menu items
          </Button>
          <div className="flex flex-wrap gap-2">
            <Button look="secondary">Hold order</Button>
            <Button look="urgent">Retry sync</Button>
            <Button look="danger">Cancel item</Button>
            <Button look="quiet">Owner email login</Button>
            <Button busy>Saving</Button>
            <Button disabled>Send to kitchen</Button>
          </div>
        </Section>

        <Section title="Fields">
          <Field label="Guest name" placeholder="Name on the order" />
          <Field
            label="Amount received"
            prefix="₹"
            inputMode="numeric"
            defaultValue="500"
            hint="Cash only"
          />
          <Field
            label="Phone"
            prefix="+91"
            inputMode="tel"
            defaultValue="12345"
            error="Enter 10 digits"
          />
        </Section>

        <Section title="Choices">
          <Checkbox label="Tables" hint="Needs Menu" checked={ticked} onChange={setTicked} />
          <Toggle label="Open late" checked={ticked} onChange={setTicked} />
          <Select
            label="Portion"
            value={size}
            options={[
              { value: 'half', label: 'Half' },
              { value: 'full', label: 'Full' },
            ]}
            onChange={setSize}
          />
          <TextArea label="Reason" hint="At least 5 letters" />
        </Section>
        <Section title="Status chips">
          <div className="flex flex-wrap gap-2">
            {(Object.keys(STATUSES) as Status[]).map((status) => (
              <Chip key={status} status={status} />
            ))}
          </div>
        </Section>

        <Section title="Food marks">
          <DietMark diet="veg" />
          <DietMark diet="egg" />
          <DietMark diet="non_veg" />
        </Section>

        <Section title="Sheet, dialog, toast, lock">
          <div className="flex flex-wrap gap-2">
            <Button look="secondary" onClick={() => setOpen('sheet')}>
              Open sheet
            </Button>
            <Button look="secondary" onClick={() => setOpen('dialog')}>
              Open dialog
            </Button>
            <Button look="secondary" onClick={() => toast('Order sent to kitchen')}>
              Show success
            </Button>
            <Button
              look="secondary"
              onClick={() => toast('Could not print the bill', { failed: true })}
            >
              Show failure
            </Button>
            <Button look="secondary" onClick={() => setOpen('locked')}>
              Lock screen
            </Button>
          </div>
        </Section>

        <Section title="Tabs and table">
          <Tabs
            label="Orders"
            tabs={[
              {
                id: 'open',
                label: 'Open',
                content: (
                  <Table
                    caption="Open orders"
                    rows={ORDERS}
                    rowKey={(o) => o.id}
                    columns={[
                      { head: 'Table', cell: (o) => o.table },
                      { head: 'Status', cell: (o) => <Chip status={o.status} /> },
                      { head: 'Items', cell: (o) => o.items, numeric: true },
                      { head: 'Total', cell: (o) => o.total, numeric: true },
                    ]}
                  />
                ),
              },
              { id: 'held', label: 'Held', content: <p>No held orders.</p> },
              { id: 'paid', label: 'Paid', content: <p>No paid orders yet.</p> },
            ]}
          />
        </Section>

        <Section title="PIN pad">
          <PinPad error={pinError} onSubmit={() => setPinError('Wrong PIN. Try again.')} />
        </Section>

        <Section title="QR display">
          <QrDisplay value="flicker-gallery-sample" label="Sample code" part={{ at: 2, of: 4 }} />
        </Section>

        <Section title="Offline">
          <OfflineBanner queued={3} onRetry={() => toast('Still offline', { failed: true })} />
        </Section>

        <Section title="Loading">
          <Loading rows={2} />
        </Section>

        <Section title="Empty">
          <Empty title="No open orders" action={<Button>Add menu items</Button>}>
            Table 4 is seated. Add dishes to send the first order to the kitchen.
          </Empty>
        </Section>

        <Section title="Error">
          <ErrorState
            title="Could not load menu"
            action={<Button look="danger">Retry loading</Button>}
          >
            The server did not answer. The saved menu is still available.
          </ErrorState>
        </Section>
      </div>

      <Sheet
        open={open === 'sheet'}
        onClose={close}
        title="Table T4"
        actions={
          <Button block onClick={() => toast('Could not print the bill', { failed: true })}>
            Print bill
          </Button>
        }
      >
        <Field label="Kitchen note" placeholder="Less spicy" />
      </Sheet>
      <Dialog
        open={open === 'dialog'}
        onClose={close}
        title="Cancel this item?"
        actions={
          <>
            <Button look="secondary" onClick={close}>
              Keep item
            </Button>
            <Button look="danger" onClick={close}>
              Cancel item
            </Button>
          </>
        }
      >
        <p>The kitchen will be told to stop making it.</p>
      </Dialog>
    </AppShell>
  );
}
