import { ArrowLeft } from 'lucide-react';
import {
  Children,
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { cx } from './cx';
import { Mark } from './drawings';
import { KeyCap } from './KeyCap';

export type NavItem = {
  label: string;
  href: string;
  current?: boolean;
  wideOnly?: boolean;
  /** The key that opens it. */
  shortcut?: string | undefined;
};

/** What the page that is open says about itself. */
export type PageHead = {
  title?: string | undefined;
  back?: Back | undefined;
  /** Esc goes back too. Only where nothing typed is lost by it. */
  escape?: boolean | undefined;
};
/** An address, or a step back inside the page. */
export type Back = string | (() => void);

const HeadContext = createContext<Dispatch<SetStateAction<PageHead | undefined>> | null>(null);

const BackContext = createContext<{ to?: Back | undefined; go: () => void }>({
  go: () => undefined,
});
/** Where the arrow in the app's header leads now, for a page that also says it in words. */
export const useWayBack = () => useContext(BackContext);

/** Puts the page's own name and way back in the app's header. False: there is none to put it in. */
export function usePageHead({ title, back, escape }: PageHead): boolean {
  const put = useContext(HeadContext);
  useLayoutEffect(() => {
    const mine = { title, back, escape };
    put?.(mine);
    // The next page may have put its own there already.
    return () => put?.((now) => (now === mine ? undefined : now));
  }, [put, title, back, escape]);
  return put !== null;
}

/** A page's name, its way back and its actions. The name is shown once, in the app's header. */
export function PageHeader({
  title,
  back,
  escape,
  children,
}: {
  title: string;
  back?: Back | undefined;
  escape?: boolean | undefined;
  children?: ReactNode;
}) {
  const inShell = usePageHead({ title, back, escape });
  if (inShell) {
    if (Children.toArray(children).length === 0) return null;
    return (
      <div className="flex min-h-touch flex-wrap items-center gap-2 lg:justify-end print:hidden">
        {children}
      </div>
    );
  }
  return (
    <div className="flex min-h-touch flex-wrap items-center gap-2 print:hidden">
      {back !== undefined && <BackArrow to={back} escape={escape} />}
      <h2 className="min-w-0 grow truncate text-heading">{title}</h2>
      {children}
    </div>
  );
}

function BackArrow({
  to,
  escape,
  onLeave,
}: {
  to: Back;
  escape?: boolean | undefined;
  onLeave?: ((href: string) => void) | undefined;
}) {
  const shortcut = escape ? 'Escape' : undefined;
  const look = '-ml-3 grid size-touch shrink-0 place-items-center rounded';
  const arrow = <ArrowLeft aria-hidden className="size-5" />;
  return typeof to === 'string' ? (
    <a
      href={to}
      aria-label="Back"
      aria-keyshortcuts={shortcut}
      className={look}
      onClick={(e) => {
        if (!onLeave || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onLeave(to);
      }}
    >
      {arrow}
    </a>
  ) : (
    <button
      type="button"
      onClick={to}
      aria-label="Back"
      aria-keyshortcuts={shortcut}
      className={look}
    >
      {arrow}
    </button>
  );
}

export type AppShellProps = {
  title: string;
  subtitle?: string;
  /** The mark beside the title, where the title is the product's name. */
  mark?: boolean;
  /** Top right: usually the sync chip. */
  status?: ReactNode;
  /** Bottom bar on a phone, left sidebar on a wide screen. Five at most on a phone. */
  nav?: NavItem[];
  /** Where the arrow leads, from what the page says. With it, pages put their names up here. */
  wayBack?: (head: PageHead | undefined) => Back | undefined;
  /** Follows the arrow. Without it the arrow is a plain link. */
  onLeave?: (href: string) => void;
  /** Something in the bar was pressed. */
  onNav?: (href: string) => void;
  children: ReactNode;
};

export function AppShell({
  title,
  subtitle,
  mark,
  status,
  nav = [],
  wayBack,
  onLeave,
  onNav,
  children,
}: AppShellProps) {
  const [head, setHead] = useState<PageHead>();
  const back = wayBack?.(head);
  return (
    <div className={cx('flex min-h-dvh flex-col', nav.length > 0 && 'lg:pl-56 print:pl-0')}>
      <header className="sticky top-0 z-10 flex print:hidden min-h-14 items-center justify-between gap-3 bg-surface px-4 py-2 lg:px-8 lg:pt-5">
        <div className="flex min-w-0 items-center">
          {back !== undefined && <BackArrow to={back} escape={head?.escape} onLeave={onLeave} />}
          {mark && <Mark className="mr-2 size-7 text-primary" />}
          <div className="min-w-0">
            <h1 className="line-clamp-2 text-heading break-words max-[25rem]:text-title lg:text-headline">
              {head?.title ?? title}
            </h1>
            {subtitle && (
              <p className="truncate text-caption text-on-surface-variant">{subtitle}</p>
            )}
          </div>
        </div>
        {status}
      </header>
      <main
        className={cx(
          'mx-auto w-full max-w-6xl grow px-4 pt-2 pb-6 lg:mx-0 lg:px-8 lg:pt-3',
          nav.length > 0 && 'pb-24 lg:pb-8',
        )}
      >
        <HeadContext.Provider value={wayBack ? setHead : null}>
          <BackContext.Provider
            value={{
              to: back,
              go: () => {
                if (typeof back === 'function') back();
                else if (back !== undefined) onLeave?.(back);
              },
            }}
          >
            {children}
          </BackContext.Provider>
        </HeadContext.Provider>
      </main>
      {nav.length > 0 && (
        <nav
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-10 flex print:hidden border-t border-outline-variant bg-surface-bright pb-[env(safe-area-inset-bottom)] lg:inset-y-0 lg:right-auto lg:w-56 lg:flex-col lg:gap-0.5 lg:overflow-y-auto lg:border-0 lg:bg-surface lg:p-3 lg:pt-6"
        >
          <Mark className="mb-5 ml-3 hidden size-8 text-primary lg:block" />
          {nav.map((item) => (
            <a
              key={item.href}
              href={item.href}
              onClick={() => onNav?.(item.href)}
              aria-current={item.current ? 'page' : undefined}
              aria-keyshortcuts={item.shortcut}
              className={cx(
                item.wideOnly ? 'hidden lg:flex' : 'flex',
                'relative min-h-14 flex-1 flex-col items-center justify-center text-center text-label -outline-offset-2 lg:rounded',
                'lg:min-h-touch lg:flex-none lg:flex-row lg:justify-start lg:gap-2 lg:px-3 lg:text-left lg:text-label-lg',
                item.current ? 'text-on-surface lg:bg-surface-bright' : 'text-on-surface-variant',
              )}
            >
              {/* A bar as well as the colour marks the current page. */}
              {item.current && (
                <span
                  aria-hidden
                  className="absolute inset-x-3 top-0 h-1 bg-primary lg:inset-x-auto lg:inset-y-3 lg:left-0 lg:h-auto lg:w-1"
                />
              )}
              {item.label}
              {item.shortcut && <KeyCap keys={item.shortcut} />}
            </a>
          ))}
        </nav>
      )}
    </div>
  );
}
