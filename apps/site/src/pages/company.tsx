import {
  Blocks,
  MessageCircle,
  Printer,
  Smartphone,
  ToggleRight,
  Upload,
  Wallet,
  Wrench,
} from 'lucide-react';
import { Card, ComingSoon, LinkButton, PageTitle } from '../parts';
import type { Settings } from '../settings';

const PRINCIPLES = [
  {
    Icon: Blocks,
    title: 'Pick only what you need',
    text: 'Features stand on their own. The one exception: QR ordering needs Menu.',
  },
  {
    Icon: ToggleRight,
    title: 'You stay in control',
    text: 'Approved features can be switched on and off by the restaurant.',
  },
  {
    Icon: Smartphone,
    title: 'In the browser',
    text: 'Nothing has to be installed.',
  },
];

export function About({ name }: Settings) {
  return (
    <>
      <PageTitle title="About AnatomLabs">
        AnatomLabs makes {name}, a restaurant platform for India made of separate features.
      </PageTitle>
      <section className="flex flex-col gap-2">
        <h2 className="text-title">How it is designed</h2>
        {PRINCIPLES.map(({ Icon, title, text }) => (
          <Card key={title} className="flex gap-3">
            <Icon aria-hidden className="size-5 shrink-0 text-primary" />
            <div className="flex flex-col gap-1">
              <h3 className="text-body-lg font-semibold">{title}</h3>
              <p className="text-on-surface-variant">{text}</p>
            </div>
          </Card>
        ))}
      </section>
      <LinkButton href="/contact">Contact us</LinkButton>
    </>
  );
}

const GUIDES = [
  { Icon: Wrench, title: 'Setting up your restaurant', text: 'From signup to the first order' },
  { Icon: Upload, title: 'Uploading your menu', text: 'Using an Excel or CSV file' },
  { Icon: Printer, title: 'Printing', text: 'Connecting a printer' },
  { Icon: Wallet, title: 'Taking payments', text: 'Cash, card and UPI' },
];

export function Help() {
  return (
    <>
      <PageTitle title="Help">
        The guides are being written. Until then, contact us and we will help.
      </PageTitle>
      <ul className="flex flex-col gap-2">
        {GUIDES.map(({ Icon, title, text }) => (
          <li key={title}>
            <Card className="flex gap-3">
              <Icon aria-hidden className="size-5 shrink-0 text-primary" />
              <div className="flex flex-col items-start gap-1">
                <h2 className="text-body-lg font-semibold">{title}</h2>
                <p className="text-on-surface-variant">{text}</p>
                <ComingSoon />
              </div>
            </Card>
          </li>
        ))}
      </ul>
      <Card className="flex flex-col gap-3">
        <h2 className="text-title">Need something else?</h2>
        <LinkButton href="/contact">
          <MessageCircle aria-hidden className="size-5" />
          Contact us
        </LinkButton>
      </Card>
    </>
  );
}
