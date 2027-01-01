import { useEffect, useRef, type ReactNode } from 'react';
import { isCalm } from '../look';

const MOST_DEG = 12;
/** What lies on the card moves this far, so that it seems to stand above the paper. */
const LIFT_PX = 5;

/** The card follows a finger, and swings back when it is let go. Up and down still scrolls the page. */
export function Lean({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let held: number | undefined;
    const raised = () => el.querySelector<HTMLElement>('[data-raised]');
    const down = (e: PointerEvent) => {
      if (e.isPrimary && !isCalm()) held = e.pointerId;
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== held) return;
      const box = el.getBoundingClientRect();
      const part = (at: number, from: number, size: number) =>
        Math.max(-1, Math.min(1, ((at - from) / size) * 2 - 1));
      const x = part(e.clientX, box.x, box.width);
      const y = part(e.clientY, box.y, box.height);
      el.style.transform = `perspective(800px) rotateX(${-y * MOST_DEG}deg) rotateY(${x * MOST_DEG}deg)`;
      const top = raised();
      if (top) top.style.transform = `translate(${x * LIFT_PX}px, ${y * LIFT_PX}px)`;
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== held) return;
      held = undefined;
      for (const part of [el, raised()]) {
        if (!part || part.style.transform === '') continue;
        const from = part.style.transform;
        part.style.transform = '';
        part.animate([{ transform: from }, { transform: 'none' }], {
          duration: 520,
          // Past the middle once, as paper does.
          easing: 'cubic-bezier(0.3, 1.9, 0.5, 1)',
        });
      }
    };
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);
  return (
    <div ref={ref} className="touch-pan-y select-none">
      {children}
    </div>
  );
}
