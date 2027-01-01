import { EnquiryForm } from '../form';
import { LinkButton, PageTitle, Rows } from '../parts';
import type { Settings } from '../settings';

const PRINCIPLES = [
  {
    title: 'Pick only what you need',
    text: 'Features stand on their own. The one exception: QR ordering needs Menu.',
  },
  {
    title: 'You stay in control',
    text: 'Approved features can be switched on and off by the restaurant.',
  },
  { title: 'In the browser', text: 'Nothing has to be installed.' },
];

export function About({ name }: Settings) {
  return (
    <>
      <PageTitle title="About AnatomLabs">
        AnatomLabs makes {name}, a restaurant platform for India made of separate features.
      </PageTitle>
      <Rows>
        {PRINCIPLES.map(({ title, text }) => (
          <li key={title} className="py-4">
            <h2 className="text-title">{title}</h2>
            <p className="text-body-lg text-on-surface-variant">{text}</p>
          </li>
        ))}
      </Rows>
      <LinkButton href="/contact" className="self-start">
        Contact us
      </LinkButton>
    </>
  );
}

const GUIDES = [
  { title: 'Setting up your restaurant', text: 'From signup to the first order' },
  { title: 'Uploading your menu', text: 'Using an Excel or CSV file' },
  { title: 'Printing', text: 'Connecting a printer' },
  { title: 'Taking payments', text: 'Cash, card and UPI' },
];

export function Help() {
  return (
    <>
      <PageTitle title="Help">
        The guides are being written. Until then, ask us here and we will help.
      </PageTitle>
      <EnquiryForm
        about="help"
        submit="Ask for help"
        message="What do you need help with?"
        needed
      />
      <section className="flex flex-col gap-3 pt-4">
        <h2 className="text-title">Guides on the way</h2>
        <Rows>
          {GUIDES.map(({ title, text }) => (
            <li key={title} className="py-4">
              <h3 className="text-body-lg font-semibold">{title}</h3>
              <p className="text-on-surface-variant">{text}</p>
            </li>
          ))}
        </Rows>
      </section>
    </>
  );
}
