import type { ReactNode } from 'react';
import { About, Help } from './pages/company';
import { Contact, Demo, Pricing } from './pages/enquiry';
import { Features } from './pages/features';
import { Home } from './pages/home';
import { Privacy, Refunds, Terms } from './pages/legal';
import { Maintenance, NotFound } from './pages/states';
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
  title: (name) => (p.path === '/' ? `${name}: ${p.title}` : `${p.title} · ${name}`),
});

export const PAGES: Page[] = [
  page({
    path: '/',
    title: 'software for Indian restaurants',
    description: 'Table billing and kitchen flow for Indian cafes and restaurants. Coming soon.',
    body: Home,
    wide: true,
  }),
  page({
    path: '/features',
    title: 'Features',
    description: 'What is being built: menu, QR ordering, tables, kitchen screen and GST billing.',
    body: Features,
    wide: true,
  }),
  page({ path: '/demo', title: 'Book a demo', description: 'Ask for a short demo.', body: Demo }),
  page({
    path: '/pricing',
    title: 'Pricing',
    description: 'One monthly total for the features an outlet picks.',
    body: Pricing,
  }),
  page({
    path: '/about',
    title: 'About AnatomLabs',
    description: 'Who is building it, and what we stand for.',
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
    title: 'Privacy policy (draft)',
    description: 'Draft privacy policy.',
    body: Privacy,
    hidden: true,
  }),
  page({
    path: '/terms',
    title: 'Terms of service (draft)',
    description: 'Draft terms of service.',
    body: Terms,
    hidden: true,
  }),
  page({
    path: '/refunds',
    title: 'Refund policy (draft)',
    description: 'Draft refund policy.',
    body: Refunds,
    hidden: true,
  }),
  page({
    path: '/maintenance',
    title: 'Maintenance',
    description: 'Down for an upgrade.',
    body: Maintenance,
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
