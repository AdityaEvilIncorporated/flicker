import { LinkButton, PageTitle, PlainLink, Rows } from '../parts';
import { signupUrl, type Settings } from '../settings';

/** The phone number and email in the build settings. A build may have one, both or neither. */
function Ways({ email, phone }: Settings) {
  const ways = [
    phone && {
      label: 'Phone',
      value: phone,
      href: `tel:${phone.replace(/[^+\d]/g, '')}`,
    },
    email && { label: 'Email', value: email, href: `mailto:${email}` },
  ].filter((way) => !!way);
  if (ways.length === 0) {
    return <p className="text-body-lg">Our phone number and email are not published yet.</p>;
  }
  return (
    <Rows>
      {ways.map(({ label, value, href }) => (
        <li key={label} className="flex flex-wrap items-center gap-x-6 py-2">
          <span className="w-14 text-body-lg text-on-surface-variant">{label}</span>
          <a
            href={href}
            className="flex min-h-touch items-center text-lg font-semibold break-all underline decoration-1 underline-offset-4"
          >
            {value}
          </a>
        </li>
      ))}
    </Rows>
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

const BILLING = [
  'You see the price before you agree to it.',
  'You see the old and new total before any change.',
  'Nothing is charged without your approval.',
  'A feature you remove stops at the next billing date.',
];

export function Pricing(settings: Settings) {
  const signup = signupUrl(settings);
  return (
    <>
      <PageTitle title="Pricing">
        Each restaurant gets its own price for the features it picks, in rupees.
      </PageTitle>
      <section className="flex flex-col gap-3">
        <h2 className="text-title">How billing works</h2>
        <Rows>
          {BILLING.map((line) => (
            <li key={line} className="py-3 text-body-lg">
              {line}
            </li>
          ))}
        </Rows>
      </section>
      {signup && (
        <section className="flex flex-col gap-3">
          <h2 className="text-title">Get your price</h2>
          <p className="text-body-lg text-on-surface-variant">
            Sign up and pick your features. We check each request by hand, then send you the price.
          </p>
          <LinkButton href={signup} className="self-start">
            Sign up
          </LinkButton>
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
        {reachable(settings) && 'Call or write to us. We can also show you how it works.'}
      </PageTitle>
      <Ways {...settings} />
      {reachable(settings) && (
        <div>
          <PlainLink href="/demo">Book a demo</PlainLink>
        </div>
      )}
    </>
  );
}
