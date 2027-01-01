import type { ReactNode } from 'react';
import { About, Help } from './pages/company';
import { Contact, Demo, Pricing } from './pages/enquiry';
import { Features } from './pages/features';
import { Home } from './pages/home';
import { Privacy, Refunds, Terms } from './pages/legal';
import { Maintenance, MessageNotSent, MessageSent, NotFound } from './pages/states';
import type { Settings } from './settings';

export type Page = {
  path: string;
  file: string;
  title: (name: string) => string;
  description: string;
  body: (settings: Settings) => ReactNode;
  wide?: boolean;
  /** Kept out of search results. */
  hidden?: boolean;
};

const page = (p: Omit<Page, 'file' | 'title'> & { title: string; file?: string }): Page => ({
  ...p,
  file: p.file ?? `${p.path.slice(1) || 'index'}.html`,
  title: (name) => (p.path === '/' ? `${name}: ${p.title}` : `${p.title}, ${name}`),
});

export const PAGES: Page[] = [
  page({
    path: '/',
    title: 'software for Indian restaurants',
    description: 'Restaurant software for India, made of features you can switch on and off.',
    body: Home,
    wide: true,
  }),
  page({
    path: '/features',
    title: 'Features',
    description: 'Menu, orders, tables, kitchen and billing are ready. What comes later is marked.',
    body: Features,
    wide: true,
  }),
  page({ path: '/demo', title: 'Book a demo', description: 'Ask for a short demo.', body: Demo }),
  page({
    path: '/pricing',
    title: 'Pricing',
    description: 'One total for the features a restaurant picks.',
    body: Pricing,
  }),
  page({
    path: '/about',
    title: 'About AnatomLabs',
    description: 'Who is building it.',
    body: About,
  }),
  page({
    path: '/contact',
    title: 'Contact',
    description: 'How to reach AnatomLabs.',
    body: Contact,
  }),
  page({ path: '/help', title: 'Help', description: 'Help and shift guides.', body: Help }),
  page({
    path: '/privacy',
    title: 'Privacy policy',
    description: 'How data is handled.',
    body: Privacy,
  }),
  page({
    path: '/terms',
    title: 'Terms of service',
    description: 'The terms of using the service.',
    body: Terms,
  }),
  page({
    path: '/refunds',
    title: 'Refund policy',
    description: 'Cancelling and refunds.',
    body: Refunds,
  }),
  page({
    path: '/maintenance',
    title: 'Maintenance',
    description: 'Down for an upgrade.',
    body: Maintenance,
    hidden: true,
  }),
  // Where a form ends. The names are also in apps/api/src/enquiries and infra/edge/worker.mjs.
  page({
    path: '/message-sent',
    title: 'Message sent',
    description: 'Your message has arrived.',
    body: MessageSent,
    hidden: true,
  }),
  page({
    path: '/message-not-sent',
    title: 'Message not sent',
    description: 'Your message did not arrive.',
    body: MessageNotSent,
    hidden: true,
  }),
  // Cloudflare Pages serves 404.html by itself for an address it does not have.
  page({
    path: '/404',
    title: 'Page not found',
    description: 'Page not found.',
    body: NotFound,
    hidden: true,
  }),
];
