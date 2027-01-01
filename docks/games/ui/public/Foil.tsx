import { useEffect, useRef, type PointerEvent } from 'react';

const [COLUMNS, ROWS] = [24, 14];
/** So much has to be rubbed off before the rest goes by itself. */
const ENOUGH = 0.5;
const COIN = 26;

/**
 * Brushed steel over the result, like the counter it is handed over at. It is rubbed off with a finger.
 * Nothing is decided here: the server drew the card when it was given out.
 */
export function Foil({ onOpen }: { onOpen: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const rubbed = useRef(new Set<number>());
  const last = useRef<{ x: number; y: number } | undefined>(undefined);

  useEffect(() => {
    const el = canvas.current;
    const pen = el?.getContext('2d');
    if (!el || !pen) return;
    const draw = () => {
      // A turned phone begins with a whole foil again.
      rubbed.current.clear();
      const { width, height } = el.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      el.width = Math.round(width * scale);
      el.height = Math.round(height * scale);
      pen.scale(scale, scale);
      const style = getComputedStyle(el);
      pen.fillStyle = style.backgroundColor;
      pen.fillRect(0, 0, width, height);
      // The marks of the brush, all in one direction. The same each time, so that nothing flickers.
      let seed = 7;
      const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let y = 0; y < height; y += 1) {
        pen.fillStyle = next() > 0.5 ? '#ffffff' : '#000000';
        pen.globalAlpha = next() * 0.09;
        const from = next() * width;
        pen.fillRect(from - width * 0.6, y, width * (0.4 + next() * 0.8), 1);
      }
      pen.globalAlpha = 1;
      pen.fillStyle = style.color;
      pen.font = `700 28px ${style.fontFamily}`;
      pen.textAlign = 'center';
      pen.textBaseline = 'middle';
      pen.fillText('Scratch here', width / 2, height / 2);
      el.style.backgroundColor = 'transparent';
    };
    draw();
    let { width } = el.getBoundingClientRect();
    const watch = new ResizeObserver(() => {
      const now = el.getBoundingClientRect().width;
      if (Math.abs(now - width) < 1) return;
      width = now;
      el.style.backgroundColor = '';
      draw();
    });
    watch.observe(el);
    // The narrow letters may arrive after the first drawing.
    let gone = false;
    void document.fonts?.load(`700 28px ${getComputedStyle(el).fontFamily}`).then(() => {
      if (gone || rubbed.current.size > 0) return;
      el.style.backgroundColor = '';
      draw();
    });
    return () => {
      gone = true;
      watch.disconnect();
    };
  }, []);

  const rub = (e: PointerEvent<HTMLCanvasElement>) => {
    const el = canvas.current;
    const pen = el?.getContext('2d');
    if (!el || !pen || (e.pointerType === 'mouse' && e.buttons === 0)) return;
    const box = el.getBoundingClientRect();
    const to = { x: e.clientX - box.left, y: e.clientY - box.top };
    const from = last.current ?? to;
    last.current = to;
    pen.globalCompositeOperation = 'destination-out';
    pen.lineWidth = COIN * 2;
    pen.lineCap = 'round';
    pen.beginPath();
    pen.moveTo(from.x, from.y);
    pen.lineTo(to.x + 0.01, to.y);
    pen.stroke();
    pen.globalCompositeOperation = 'source-over';
    const [w, h] = [box.width / COLUMNS, box.height / ROWS];
    const steps = Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 8) + 1;
    for (let s = 0; s <= steps; s += 1) {
      const [x, y] = [
        from.x + ((to.x - from.x) * s) / steps,
        from.y + ((to.y - from.y) * s) / steps,
      ];
      for (let i = 0; i < COLUMNS * ROWS; i += 1) {
        const [cx, cy] = [((i % COLUMNS) + 0.5) * w, (Math.floor(i / COLUMNS) + 0.5) * h];
        if (Math.hypot(cx - x, cy - y) < COIN) rubbed.current.add(i);
      }
    }
    if (rubbed.current.size >= COLUMNS * ROWS * ENOUGH) onOpen();
  };
  const lift = () => (last.current = undefined);
  return (
    <canvas
      ref={canvas}
      aria-hidden
      className="figure absolute inset-0 size-full cursor-grab touch-none rounded-lg bg-[color-mix(in_srgb,var(--ui-outline)_45%,var(--ui-surface-bright))] text-on-surface"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        rub(e);
      }}
      onPointerMove={rub}
      onPointerUp={lift}
      onPointerCancel={lift}
    />
  );
}
