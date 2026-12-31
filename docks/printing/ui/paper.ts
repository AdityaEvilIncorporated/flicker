import type { Logo, Slip } from '../slips';
import { slipLines } from '../slips';

/**
 * Prints through the browser's own print window, on whatever printer the device has. The slip is put on
 * the page for that moment, and everything else is left off the paper. The browser never says whether
 * somebody pressed Print or Cancel.
 */

/** 48 letters across 72 mm, and 32 across 48 mm: a letter of this type is 0.6 as wide as it is high. */
const LETTER_MM = 2.5;
const LINE_MM = 3.3;
const EDGE_MM = 4;
/** Some phones say nothing at all when the window closes. */
const LONGEST_MS = 60_000;

/** The picture as the printer would put it on paper: one dot for each bit. */
export function drawLogo({ width, height, rows }: Logo): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width, height });
  const context = canvas.getContext('2d');
  const picture = context?.createImageData(width, height);
  if (!context || !picture) return canvas;
  for (let i = 0; i < width * height; i++) {
    const black = ((rows[i >> 3] ?? 0) >> (7 - (i & 7))) & 1;
    picture.data.set(black ? [0, 0, 0, 255] : [255, 255, 255, 255], i * 4);
  }
  context.putImageData(picture, 0, 0);
  return canvas;
}

/** Resolves when the window has closed. `clear` takes the slip off the page again. */
export async function openPrintWindow(slip: Slip, logo?: Logo): Promise<{ clear: () => void }> {
  const lines = slipLines(slip);
  const page = document.createElement('div');
  page.dataset['slip'] = '';
  page.setAttribute('aria-hidden', 'true');
  let height = 2 * EDGE_MM;
  if (logo && slip.content.kind === 'bill') {
    const picture = drawLogo(logo);
    page.append(picture);
    height += logo.height / 8 + 2;
  }
  for (const { text, bold, size = 1 } of lines) {
    const line = document.createElement('div');
    line.textContent = text === '' ? ' ' : text;
    if (bold) line.dataset['bold'] = '';
    if (size > 1) line.dataset['big'] = '';
    page.append(line);
    height += LINE_MM * size;
  }
  // A style sheet made here is allowed where the page's rules forbid styles written into it.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    [data-slip] { display: none; }
    @media print {
      @page { size: ${slip.paper}mm ${Math.ceil(height)}mm; margin: 0; }
      html, body { background: #fff !important; }
      body > :not([data-slip]) { display: none !important; }
      [data-slip] { display: block; box-sizing: border-box; width: ${slip.paper}mm;
        padding: ${EDGE_MM}mm; color: #000; white-space: pre;
        font: ${LETTER_MM}mm/${LINE_MM}mm ui-monospace, Consolas, Menlo, 'DejaVu Sans Mono', monospace; }
      [data-slip] [data-bold] { font-weight: 700; }
      [data-slip] [data-big] { font-size: ${2 * LETTER_MM}mm; line-height: ${2 * LINE_MM}mm; }
      [data-slip] canvas { display: block; margin: 0 auto 2mm; width: ${(logo?.width ?? 0) / 8}mm; }
    }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  document.body.append(page);
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, LONGEST_MS);
    window.addEventListener(
      'afterprint',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    window.print();
  });
  return {
    clear() {
      page.remove();
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
    },
  };
}
