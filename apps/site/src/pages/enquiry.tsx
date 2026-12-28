import { Mail, Phone } from 'lucide-react';
import { Card, ClosedForm, PageTitle } from '../parts';
import type { Settings } from '../settings';

/** How to reach us while the forms are switched off. */
function Instead({ email, phone, closed }: Settings & { closed: string }) {
  if (email) {
    return (
      <>
        Email{' '}
        <a className="font-semibold underline" href={`mailto:${email}`}>
          {email}
        </a>{' '}
        instead.
      </>
    );
  }
  if (phone) {
    return (
      <>
        Call{' '}
        <a className="font-semibold underline" href={telHref(phone)}>
          {phone}
        </a>{' '}
        instead.
      </>
    );
  }
  return closed;
}

const telHref = (phone: string) => `tel:${phone.replace(/[^+\d]/g, '')}`;

export function Demo(settings: Settings) {
  return (
    <>
      <PageTitle title="Book a 15-minute demo">A short walk through on your own phone.</PageTitle>
      <ClosedForm
        title="Your details"
        action="Request a callback"
        fields={[
          { label: 'Your name', autoComplete: 'name' },
          { label: 'Restaurant or cafe name', autoComplete: 'organization' },
          { label: 'WhatsApp or mobile number', type: 'tel', prefix: '+91' },
          { label: 'City', autoComplete: 'address-level2' },
        ]}
      >
        <Instead {...settings} closed="Demo bookings are not open yet." />
      </ClosedForm>
    </>
  );
}

export function Pricing(settings: Settings) {
  return (
    <>
      <PageTitle title="Pay only for the features you use">
        Each outlet gets one monthly total for the features it picks, in rupees. Prices are not set
        yet.
      </PageTitle>
      <Card className="flex flex-col gap-2">
        <h2 className="text-title">How billing will work</h2>
        <ul className="list-disc pl-5 text-on-surface-variant">
          <li>You see the old and new total before any change.</li>
          <li>Nothing is charged without your approval.</li>
          <li>A feature you remove stops at the next billing date.</li>
        </ul>
      </Card>
      <ClosedForm
        title="Ask for a quote"
        action="Send pricing enquiry"
        fields={[{ label: 'Number of outlets', inputMode: 'numeric' }, { label: 'Email or phone' }]}
      >
        <Instead {...settings} closed="We are not taking enquiries yet." />
      </ClosedForm>
    </>
  );
}

export function Contact(settings: Settings) {
  const ways = [
    {
      label: 'Phone',
      Icon: Phone,
      value: settings.phone,
      href: telHref(settings.phone ?? ''),
    },
    { label: 'Email', Icon: Mail, value: settings.email, href: `mailto:${settings.email}` },
  ];
  return (
    <>
      <PageTitle title="Contact AnatomLabs">Questions about setup, printers or billing.</PageTitle>
      <ul className="flex flex-col gap-2">
        {ways.map(({ label, Icon, value, href }) => (
          <li key={label}>
            <Card className="flex items-center gap-3">
              <Icon aria-hidden className="size-5 shrink-0 text-primary" />
              <span className="flex min-w-0 flex-col">
                <span className="text-label">{label}</span>
                {value ? (
                  <a
                    href={href}
                    className="flex min-h-touch items-center text-body-lg break-all underline"
                  >
                    {value}
                  </a>
                ) : (
                  <span className="text-on-surface-variant">Not published yet</span>
                )}
              </span>
            </Card>
          </li>
        ))}
      </ul>
      <ClosedForm
        title="Send a message"
        action="Send message"
        fields={[
          { label: 'Your name', autoComplete: 'name' },
          { label: 'Phone number', type: 'tel', prefix: '+91' },
          { label: 'Topic' },
          { label: 'Message' },
        ]}
      >
        <Instead {...settings} closed="We are not taking messages yet." />
      </ClosedForm>
    </>
  );
}
