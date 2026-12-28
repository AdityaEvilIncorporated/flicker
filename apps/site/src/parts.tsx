import { Button, cx, Field } from '@flicker/ui';
import { ChevronRight, Clock, Info } from 'lucide-react';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';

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

type FieldSpec = ComponentPropsWithoutRef<typeof Field>;

/**
 * A form that is shown but switched off. It has no address to send to, so nothing typed here can
 * leave the page. T-016 connects these.
 */
export function ClosedForm({
  title,
  fields,
  action,
  children,
}: {
  title: string;
  fields: FieldSpec[];
  action: string;
  children?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-title">{title}</h2>
      <Notice title="This form is not connected yet">
        Nothing can be sent from here for now. {children}
      </Notice>
      <form>
        <fieldset disabled className="flex flex-col gap-3 opacity-60">
          <legend className="sr-only">{title}</legend>
          {fields.map((field) => (
            <Field key={field.label} id={`f-${field.label.replace(/\W+/g, '-')}`} {...field} />
          ))}
          <Button type="submit" block disabled>
            {action}
          </Button>
        </fieldset>
      </form>
    </section>
  );
}
