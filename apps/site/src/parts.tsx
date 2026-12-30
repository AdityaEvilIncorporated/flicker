import { cx } from '@flicker/ui';
import { ChevronRight, CircleCheck, Clock, Info } from 'lucide-react';
import type { ReactNode } from 'react';

const LINK_LOOKS = {
  primary: 'bg-primary text-on-primary border-primary',
  secondary: 'bg-surface-bright text-on-surface border-outline',
};

/** A link that looks like a `Button`, because going to a page is not an action. */
export function LinkButton({
  href,
  look = 'primary',
  className,
  children,
}: {
  href: string;
  look?: keyof typeof LINK_LOOKS;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className={cx(
        'inline-flex min-h-touch items-center justify-center gap-2 rounded border px-5 py-2 text-label-lg',
        LINK_LOOKS[look],
        className,
      )}
    >
      {children}
    </a>
  );
}

export function RowLink({
  href,
  icon,
  children,
}: {
  href: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className="flex min-h-touch items-center gap-3 rounded-md border border-outline-variant bg-surface-bright px-4 py-3 text-body-lg font-semibold"
    >
      <span className="text-primary">{icon}</span>
      <span className="grow">{children}</span>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-on-surface-variant" />
    </a>
  );
}

export function ComingSoon() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-secondary-container px-2.5 py-1 text-label whitespace-nowrap text-on-secondary-container">
      <Clock aria-hidden className="size-4" />
      Coming soon
    </span>
  );
}

export function Ready() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-ready px-2.5 py-1 text-label whitespace-nowrap text-on-ready">
      <CircleCheck aria-hidden className="size-4" />
      Ready
    </span>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cx('rounded-md border border-outline-variant bg-surface-bright p-4', className)}
    >
      {children}
    </div>
  );
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h1 className="text-headline">{title}</h1>
      {children && <p className="text-body-lg text-on-surface-variant">{children}</p>}
    </div>
  );
}

export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-md border border-secondary bg-secondary-container p-4 text-on-secondary-container">
      <Info aria-hidden className="size-5 shrink-0" />
      <div>
        <p className="text-title">{title}</p>
        <p>{children}</p>
      </div>
    </div>
  );
}
