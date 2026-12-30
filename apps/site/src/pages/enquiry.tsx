import { Mail, Phone } from 'lucide-react';
import { Card, LinkButton, PageTitle } from '../parts';
import { signupUrl, type Settings } from '../settings';

/** The phone number and email in the build settings. A build may have one, both or neither. */
function Ways({ email, phone }: Settings) {
  const ways = [
    phone && {
      label: 'Phone',
      Icon: Phone,
      value: phone,
      href: `tel:${phone.replace(/[^+\d]/g, '')}`,
    },
    email && { label: 'Email', Icon: Mail, value: email, href: `mailto:${email}` },
  ].filter((way) => !!way);
  if (ways.length === 0) {
    return (
      <Card>
        <p>Our phone number and email are not published yet.</p>
      </Card>
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {ways.map(({ label, Icon, value, href }) => (
        <li key={label}>
          <Card className="flex items-center gap-3">
            <Icon aria-hidden className="size-5 shrink-0 text-primary" />
            <span className="flex min-w-0 flex-col">
              <span className="text-label">{label}</span>
              <a
                href={href}
                className="flex min-h-touch items-center text-body-lg break-all underline"
              >
                {value}
              </a>
            </span>
          </Card>
        </li>
      ))}
    </ul>
  );
}

const reachable = ({ email, phone }: Settings) => Boolean(email ?? phone);

export function Demo(settings: Settings) {
  return (
    <>
      <PageTitle title="Book a demo">
        {reachable(settings)
          ? 'Call or write to us with the name of your restaurant and your city, and we will arrange a time.'
          : 'Demo bookings are not open yet.'}
      </PageTitle>
      <Ways {...settings} />
    </>
  );
}

export function Pricing(settings: Settings) {
  const signup = signupUrl(settings);
  return (
    <>
      <PageTitle title="Pricing">
        Each restaurant gets its own price for the features it picks, in rupees.
      </PageTitle>
      <Card className="flex flex-col gap-2">
        <h2 className="text-title">How billing works</h2>
        <ul className="list-disc pl-5 text-on-surface-variant">
          <li>You see the price before you agree to it.</li>
          <li>You see the old and new total before any change.</li>
          <li>Nothing is charged without your approval.</li>
          <li>A feature you remove stops at the next billing date.</li>
        </ul>
      </Card>
      {signup && (
        <section className="flex flex-col gap-3">
          <h2 className="text-title">Get your price</h2>
          <p className="text-body-lg text-on-surface-variant">
            Sign up and pick your features. We check each request by hand, then send you the price.
          </p>
          <LinkButton href={signup}>Sign up</LinkButton>
        </section>
      )}
      <section className="flex flex-col gap-3">
        <h2 className="text-title">Ask about pricing</h2>
        <Ways {...settings} />
      </section>
    </>
  );
}

export function Contact(settings: Settings) {
  return (
    <>
      <PageTitle title="Contact AnatomLabs">
        {reachable(settings) && 'Call or write to us.'}
      </PageTitle>
      <Ways {...settings} />
    </>
  );
}
