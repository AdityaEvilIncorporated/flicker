import { useLayoutEffect } from 'react';

export type LookTheme = 'plain' | 'warm' | 'dark';

/** Gives the whole page the restaurant's colours while a diner's screen is shown. */
export function useLook(theme: LookTheme | undefined) {
  useLayoutEffect(() => {
    if (theme === undefined || theme === 'plain') return;
    const page = document.documentElement;
    page.dataset.look = theme;
    return () => {
      delete page.dataset.look;
    };
  }, [theme]);
}

/** A picture that does not load leaves no broken mark behind. */
const hide = (e: { currentTarget: HTMLImageElement }) => {
  e.currentTarget.hidden = true;
};

/** The wide photo at the top of a page, out to its edges. */
export function LookCover({ src, small = false }: { src: string; small?: boolean }) {
  return (
    <img
      key={src}
      src={src}
      alt=""
      onError={hide}
      className={
        small
          ? 'h-20 w-full object-cover'
          : '-mx-4 -mt-4 h-32 w-[calc(100%+2rem)] max-w-none object-cover'
      }
    />
  );
}

export function LookLogo({ src }: { src: string }) {
  return (
    <img
      key={src}
      src={src}
      alt=""
      onError={hide}
      className="size-14 shrink-0 rounded-lg object-cover"
    />
  );
}
