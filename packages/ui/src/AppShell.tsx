import type { ReactNode } from 'react';
import { cx } from './cx';

export type NavItem = {
  label: string;
  href: string;
  icon: ReactNode;
  current?: boolean;
  wideOnly?: boolean;
};

export type AppShellProps = {
  title: string;
  subtitle?: string;
  /** Top right: usually the sync chip. */
  status?: ReactNode;
  /** Bottom bar on a phone, left sidebar on a wide screen. Five at most on a phone. */
  nav?: NavItem[];
  children: ReactNode;
};

export function AppShell({ title, subtitle, status, nav = [], children }: AppShellProps) {
  return (
    <div className={cx('flex min-h-dvh flex-col', nav.length > 0 && 'lg:pl-60 print:pl-0')}>
      <header className="sticky top-0 z-10 flex print:hidden min-h-14 items-center justify-between gap-3 border-b border-outline-variant bg-surface px-4 py-2">
        <div className="min-w-0">
          <h1 className="truncate text-title">{title}</h1>
          {subtitle && <p className="truncate text-caption text-on-surface-variant">{subtitle}</p>}
        </div>
        {status}
      </header>
      <main
        className={cx(
          'mx-auto w-full max-w-5xl grow p-4 lg:p-6',
          nav.length > 0 && 'pb-24 lg:pb-6',
        )}
      >
        {children}
      </main>
      {nav.length > 0 && (
        <nav
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-10 flex print:hidden border-t border-outline-variant bg-surface-bright pb-[env(safe-area-inset-bottom)] lg:inset-y-0 lg:right-auto lg:w-60 lg:flex-col lg:gap-1 lg:border-t-0 lg:border-r lg:p-3"
        >
          {nav.map((item) => (
            <a
              key={item.href}
              href={item.href}
              aria-current={item.current ? 'page' : undefined}
              className={cx(
                item.wideOnly ? 'hidden lg:flex' : 'flex',
                'relative min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded text-caption -outline-offset-2',
                'lg:min-h-touch lg:flex-none lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:text-label-lg',
                item.current
                  ? 'text-primary lg:bg-primary-container lg:text-on-primary-container'
                  : 'text-on-surface-variant',
              )}
            >
              {/* A bar as well as the colour marks the current page on a phone. */}
              {item.current && (
                <span
                  aria-hidden
                  className="absolute inset-x-6 top-0 h-1 rounded-b-full bg-primary lg:hidden"
                />
              )}
              {item.icon}
              {item.label}
            </a>
          ))}
        </nav>
      )}
    </div>
  );
}
