import { cx } from '@flicker/ui';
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
      <h1 className="text-[2rem] leading-9 font-semibold tracking-tight lg:text-4xl lg:leading-10">
        {title}
      </h1>
      {children && (
        <p className="text-[1.0625rem] leading-6.5 text-on-surface-variant">{children}</p>
      )}
    </div>
  );
}

/** Things to read one after the other, with a line between them and no boxes. */
export function Rows({ children }: { children: ReactNode }) {
  return (
    <ul className="divide-y divide-outline-variant border-y border-outline-variant">{children}</ul>
  );
}
