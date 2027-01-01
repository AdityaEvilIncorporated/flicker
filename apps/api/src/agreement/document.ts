import type { control } from '@flicker/db';
import type { SitePage } from '@flicker/schemas';
import type { LegalDetails } from '@flicker/station/legal';

export interface AgreementDocument {
  /** The name this server's emails carry. */
  readonly product: string;
  readonly restaurant: string;
  readonly acceptedAt: Date;
  readonly acceptedEmail: string;
  readonly features: readonly control.AgreedFeature[];
  readonly monthPaise: number;
  readonly afterTrialsPaise: number;
  readonly setupPaise: number;
  readonly legal: LegalDetails;
  readonly deal: { readonly signatory: string; readonly notes: string | null } | null;
  /** In the order they are printed. */
  readonly texts: readonly {
    readonly page: SitePage;
    readonly number: number;
    readonly body: string;
  }[];
}

const TITLES: Readonly<Record<SitePage, string>> = {
  terms: 'Terms of service',
  privacy: 'Privacy policy',
  refunds: 'Refund policy',
  business: 'Business details',
};

const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
const day = (at: Date | string) =>
  new Date(at).toLocaleDateString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
const time = (at: Date) =>
  at.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });

/** One agreement as plain text, which every phone opens and every email shows. */
export function agreementText(a: AgreementDocument): string {
  const { legal, deal } = a;
  const seller = a.texts.find((t) => t.page === 'business');
  const parts = [
    `${a.product}: agreement with ${a.restaurant}`,
    `Agreed on ${day(a.acceptedAt)}, ${time(a.acceptedAt)} India time, by ${a.acceptedEmail}`,
    [
      'THE RESTAURANT',
      legal.legalName,
      legal.address,
      `GSTIN: ${legal.gstin ?? 'Not registered'}`,
      `FSSAI number: ${legal.fssai ?? 'Not given'}`,
      ...(deal ? [`Agreed for the restaurant by: ${deal.signatory}`] : []),
    ].join('\n'),
    ...(seller ? [`${a.product.toUpperCase()}\n${seller.body.trim()}`] : []),
    [
      'FEATURES',
      ...a.features.map((f) => {
        if (f.kind === 'free') return `- ${f.name}, free`;
        return f.trialEndsAt === null
          ? `- ${f.name}`
          : `- ${f.name}, free trial until ${day(f.trialEndsAt)}`;
      }),
    ].join('\n'),
    [
      'PRICE',
      `${rupees(a.monthPaise)} a month`,
      ...(a.afterTrialsPaise !== a.monthPaise
        ? [
            `${rupees(a.afterTrialsPaise)} a month if every feature on trial is kept. That needs a new yes.`,
          ]
        : []),
      ...(a.setupPaise > 0
        ? [
            `${rupees(a.setupPaise)} once, for the setup. It is charged only once, also if you agree to a new price later.`,
          ]
        : []),
    ].join('\n'),
    ...(deal?.notes ? [`FOR THIS RESTAURANT ONLY\n${deal.notes}`] : []),
    ...a.texts
      .filter((t) => t.page !== 'business')
      .map((t) => `${TITLES[t.page].toUpperCase()}, VERSION ${t.number}\n\n${t.body.trim()}`),
  ];
  return `${parts.join('\n\n')}\n`;
}
