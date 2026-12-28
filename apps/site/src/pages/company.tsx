import { Banknote, CloudOff, Gauge, Printer, QrCode, Upload, MessageCircle } from 'lucide-react';
import { Card, ComingSoon, LinkButton, PageTitle } from '../parts';
import type { Settings } from '../settings';

const VALUES = [
  {
    Icon: Gauge,
    title: 'Quick on low-cost phones',
    text: 'A captain should not wait on a spinner in the middle of a Friday dinner rush.',
  },
  {
    Icon: Banknote,
    title: 'Plain rupee pricing',
    text: 'Pay only for what your shift uses. No forced hardware bundles.',
  },
  {
    Icon: CloudOff,
    title: 'Ready for bad internet',
    text: 'Work saved on a device should never be lost or counted twice.',
  },
];

export function About({ name }: Settings) {
  return (
    <>
      <PageTitle title="Built for the floor of Indian cafes">
        AnatomLabs is building {name} for independent coffee houses, darshinis and neighbourhood
        restaurants in India.
      </PageTitle>
      <section className="flex flex-col gap-2">
        <h2 className="text-title">What we stand for</h2>
        {VALUES.map(({ Icon, title, text }) => (
          <Card key={title} className="flex gap-3">
            <Icon aria-hidden className="size-5 shrink-0 text-primary" />
            <span className="flex flex-col gap-1">
              <h3 className="text-body-lg font-semibold">{title}</h3>
              <p className="text-on-surface-variant">{text}</p>
            </span>
          </Card>
        ))}
      </section>
      <LinkButton href="/contact">Talk to us</LinkButton>
    </>
  );
}

const GUIDES = [
  { Icon: CloudOff, title: 'Taking orders offline', text: 'What happens when the Wi-Fi returns' },
  { Icon: Upload, title: 'Uploading your menu from Excel', text: 'Matching price and GST columns' },
  { Icon: Printer, title: 'Thermal printers', text: '58 mm and 80 mm pairing on Android' },
  { Icon: QrCode, title: 'UPI QR and split bills', text: 'Setting up your UPI ID' },
];

export function Help() {
  return (
    <>
      <PageTitle title="Help and shift guides">
        The guides are written as each feature is released.
      </PageTitle>
      <ul className="flex flex-col gap-2">
        {GUIDES.map(({ Icon, title, text }) => (
          <li key={title}>
            <Card className="flex gap-3">
              <Icon aria-hidden className="size-5 shrink-0 text-primary" />
              <span className="flex flex-col items-start gap-1">
                <h2 className="text-body-lg font-semibold">{title}</h2>
                <p className="text-on-surface-variant">{text}</p>
                <ComingSoon />
              </span>
            </Card>
          </li>
        ))}
      </ul>
      <Card className="flex flex-col gap-3">
        <h2 className="text-title">Still stuck?</h2>
        <LinkButton href="/contact">
          <MessageCircle aria-hidden className="size-5" />
          Contact support
        </LinkButton>
      </Card>
    </>
  );
}
