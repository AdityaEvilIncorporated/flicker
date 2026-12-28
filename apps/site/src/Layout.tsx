import { cx } from '@flicker/ui';
import { Menu, UtensilsCrossed } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Settings } from './settings';

const NAV = [
  { label: 'Features', href: '/features' },
  { label: 'Demo', href: '/demo' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'About', href: '/about' },
  { label: 'Contact', href: '/contact' },
];

const FOOT = [
  { label: 'Help', href: '/help' },
  { label: 'Terms', href: '/terms' },
  { label: 'Privacy', href: '/privacy' },
  { label: 'Refund policy', href: '/refunds' },
];

export function Layout({
  settings,
  path,
  narrow,
  children,
}: {
  settings: Settings;
  path: string;
  /** One readable column, for text and forms. */
  narrow: boolean;
  children: ReactNode;
}) {
  const current = (href: string) => (href === path ? ('page' as const) : undefined);
  const signup = settings.appUrl && `${settings.appUrl.replace(/\/+$/, '')}/#signup`;
  const links = settings.appUrl
    ? [...NAV, { label: 'Sign up', href: signup ?? '' }, { label: 'Log in', href: settings.appUrl }]
    : NAV;
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:z-20 focus:bg-surface-bright focus:p-3"
      >
        Skip to content
      </a>
      <header className="border-b border-outline-variant bg-surface-bright">
        <div className="relative mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-x-3 px-4 py-2 lg:px-6 lg:py-4">
          <a href="/" className="flex min-h-touch items-center gap-2">
            <span className="grid size-8 place-items-center rounded bg-primary text-on-primary lg:size-9">
              <UtensilsCrossed aria-hidden className="size-5" />
            </span>
            <span className="flex flex-col">
              <span className="text-body-lg leading-tight font-bold">{settings.name}</span>
              <span className="text-caption text-on-surface-variant">by AnatomLabs</span>
            </span>
          </a>

          <nav aria-label="Main" className="hidden gap-6 lg:flex">
            {NAV.map((item) => (
              <a
                key={item.href}
                href={item.href}
                aria-current={current(item.href)}
                className={cx(
                  'flex min-h-touch items-center border-b-2 text-label-lg',
                  item.href === path
                    ? 'border-primary text-primary'
                    : 'border-transparent text-on-surface-variant',
                )}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="hidden items-center gap-3 lg:flex">
            {settings.appUrl && (
              <a
                href={settings.appUrl}
                className="inline-flex min-h-touch items-center rounded border border-outline px-4 text-label-lg"
              >
                Log in
              </a>
            )}
            {signup && (
              <a
                href={signup}
                className="inline-flex min-h-touch items-center rounded border border-outline px-4 text-label-lg"
              >
                Sign up
              </a>
            )}
            <a
              href="/demo"
              className="inline-flex min-h-touch items-center rounded bg-primary px-5 text-label-lg text-on-primary"
            >
              Book a demo
            </a>
          </div>

          {/* Works without JavaScript. Open, the links push the page down, and the button stays put. */}
          <details className="open:basis-full lg:hidden">
            <summary className="absolute top-2 right-4 grid size-touch cursor-pointer list-none place-items-center rounded-md border border-outline-variant [&::-webkit-details-marker]:hidden">
              <Menu aria-hidden className="size-6" />
              <span className="sr-only">Menu</span>
            </summary>
            <nav aria-label="Menu" className="flex flex-col pt-2">
              {links.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  aria-current={current(item.href)}
                  className={cx(
                    'flex min-h-touch items-center text-body-lg font-semibold',
                    item.href === path && 'text-primary underline',
                  )}
                >
                  {item.label}
                </a>
              ))}
            </nav>
          </details>
        </div>
      </header>

      <main
        id="content"
        className={cx(
          'mx-auto flex w-full grow flex-col gap-6 px-4 py-6 lg:px-6 lg:py-8',
          narrow ? 'max-w-xl' : 'max-w-7xl',
        )}
      >
        {children}
      </main>

      <footer className="border-t border-outline-variant bg-surface-bright">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-1 px-4 py-3 text-caption text-on-surface-variant lg:flex-row lg:items-center lg:justify-between lg:px-6 lg:text-body">
          <p>© {settings.year} AnatomLabs · India</p>
          <nav aria-label="Legal and help" className="flex flex-wrap gap-x-5">
            {FOOT.map((item) => (
              <a
                key={item.href}
                href={item.href}
                aria-current={current(item.href)}
                className="flex min-h-touch items-center lg:min-h-9"
              >
                {item.label}
              </a>
            ))}
          </nav>
        </div>
      </footer>
    </div>
  );
}
