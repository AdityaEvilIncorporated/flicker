import { cx } from '@flicker/ui';
import type { ReactNode } from 'react';
import { Mark } from '@flicker/ui';
import { LinkButton } from './parts';
import { signupUrl, type Settings } from './settings';

const NAV = [
  { label: 'Features', href: '/features' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'Help', href: '/help' },
  { label: 'Contact', href: '/contact' },
];

const FOOT = [
  { label: 'About', href: '/about' },
  { label: 'Demo', href: '/demo' },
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
  const signup = signupUrl(settings);
  const links = settings.appUrl
    ? [...NAV, { label: 'Sign up', href: signup ?? '' }, { label: 'Log in', href: settings.appUrl }]
    : NAV;
  return (
    <div className="flex min-h-dvh flex-col bg-surface-bright">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:z-20 focus:bg-surface-bright focus:p-3"
      >
        Skip to content
      </a>
      <header>
        <div className="relative mx-auto flex w-full max-w-7xl flex-wrap items-center gap-x-10 px-4 py-2 lg:px-6 lg:py-4">
          <a href="/" className="flex min-h-touch items-center gap-2">
            <Mark className="size-8 text-primary" />
            <span className="text-heading font-bold">{settings.name}</span>
          </a>

          <nav aria-label="Main" className="hidden grow gap-7 lg:flex">
            {NAV.map((item) => (
              <a
                key={item.href}
                href={item.href}
                aria-current={current(item.href)}
                className={cx(
                  'flex min-h-touch items-center text-label-lg font-medium',
                  item.href === path &&
                    'underline decoration-primary decoration-2 underline-offset-8',
                )}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="hidden items-center gap-6 lg:flex">
            {settings.appUrl && (
              <a href={settings.appUrl} className="flex min-h-touch items-center text-label-lg">
                Log in
              </a>
            )}
            {signup && <LinkButton href={signup}>Sign up</LinkButton>}
          </div>

          {/* Works without JavaScript. Open, the links push the page down, and the button stays put. */}
          <details className="open:basis-full lg:hidden">
            <summary className="absolute top-2 right-4 flex min-h-touch cursor-pointer list-none items-center px-1 text-label-lg [&::-webkit-details-marker]:hidden">
              Menu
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

      <footer className="border-t border-outline-variant">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-1 px-4 py-3 text-caption text-on-surface-variant lg:flex-row lg:items-center lg:justify-between lg:px-6 lg:text-body">
          <p>© {settings.year} AnatomLabs, India</p>
          <nav aria-label="More" className="flex flex-wrap gap-x-5">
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
