import { FileWarning } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card, PageTitle } from '../parts';
import type { Settings } from '../settings';

type Part = { heading: string; text: ReactNode };

/** The words are not approved. Keep the draft mark until the owner says they are. */
function Draft({ title, parts }: { title: string; parts: Part[] }) {
  return (
    <>
      <div className="flex gap-3 rounded-md border border-error bg-error-container p-4 text-on-error-container">
        <FileWarning aria-hidden className="size-5 shrink-0" />
        <div>
          <p className="text-title">Draft, not in force</p>
          <p>These words are not final. Nothing on this page is an agreement or a promise yet.</p>
        </div>
      </div>
      <PageTitle title={title} />
      {parts.map(({ heading, text }) => (
        <Card key={heading} className="flex flex-col gap-2">
          <h2 className="text-title">{heading}</h2>
          <p className="text-on-surface-variant">{text}</p>
        </Card>
      ))}
    </>
  );
}

function Write({ email }: Settings) {
  return email ? (
    <a className="underline" href={`mailto:${email}`}>
      {email}
    </a>
  ) : (
    <a className="underline" href="/contact">
      our contact page
    </a>
  );
}

export function Privacy(settings: Settings) {
  return (
    <Draft
      title="Privacy policy"
      parts={[
        {
          heading: 'Where data is kept',
          text: 'Outlet, staff and bill records will be stored on servers in Mumbai, India.',
        },
        {
          heading: 'What we collect',
          text: 'The business name and GSTIN, staff sign-in details, and the orders and bills needed to run the service. Guest phone numbers only where the restaurant asks for them.',
        },
        {
          heading: 'No selling or ad sharing',
          text: `AnatomLabs will not sell or share guest phone numbers, menus or sales data with aggregators or ad networks.`,
        },
        {
          heading: 'Your requests',
          text: (
            <>
              To see, correct or delete your data, write to <Write {...settings} />.
            </>
          ),
        },
      ]}
    />
  );
}

export function Terms({ name }: Settings) {
  return (
    <Draft
      title="Terms of service"
      parts={[
        {
          heading: '1. Subscription and outlets',
          text: `Each ${name} subscription covers one outlet address in India. Each further outlet needs its own subscription, billed in rupees, with GST where it applies.`,
        },
        {
          heading: '2. Your data',
          text: 'Your menus, orders, bills and customer records are yours. You can export them.',
        },
        {
          heading: '3. Use and availability',
          text: 'We aim to keep the service available at all times but do not guarantee it. Offline working lets staff continue during internet cuts.',
        },
        {
          heading: '4. Law',
          text: 'These terms follow the laws of India. Disputes go to the courts of Bengaluru, Karnataka.',
        },
      ]}
    />
  );
}

export function Refunds(settings: Settings) {
  return (
    <Draft
      title="Refund policy"
      parts={[
        {
          heading: '14-day full refund',
          text: (
            <>
              If {settings.name} does not suit your shifts, ask within 14 days of your first paid
              bill for a full refund. Write to <Write {...settings} />.
            </>
          ),
        },
        {
          heading: 'Cancelling a yearly plan',
          text: 'Unused full months are refunded in proportion to the original payment method within 7 working days.',
        },
        {
          heading: 'Removing features',
          text: 'You can remove optional features at any time. The change applies from the next billing date.',
        },
      ]}
    />
  );
}
