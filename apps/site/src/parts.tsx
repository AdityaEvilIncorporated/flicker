import { cx } from '@flicker/ui';
import type { ReactNode } from 'react';

const LINK_LOOKS = {
  primary: 'bg-primary text-on-primary',
  secondary: 'bg-surface-high text-on-surface',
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
        'inline-flex min-h-touch items-center justify-center gap-2 rounded px-5 py-2 text-label-lg',
        LINK_LOOKS[look],
        className,
      )}
    >
      {children}
    </a>
  );
}

/** The second thing to do on a page. */
export function PlainLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className="inline-flex min-h-touch items-center justify-center text-label-lg underline decoration-1 underline-offset-4"
    >
      {children}
    </a>
  );
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3">
      <h1 className="figure text-[2.75rem] leading-none lg:text-6xl lg:leading-none">{title}</h1>
      {children && (
        <p className="text-[1.0625rem] leading-6.5 text-on-surface-variant">{children}</p>
      )}
    </div>
  );
}

/** Things to read one after the other, on one sheet. */
export function Rows({ children }: { children: ReactNode }) {
  return <ul className="panel-rows divide-y divide-outline-variant *:px-4">{children}</ul>;
}
