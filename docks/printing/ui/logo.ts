import { MAX_LOGO_HEIGHT, MAX_LOGO_WIDTH } from '../slips';

/** Dots darker than this are black. */
const DARK = 160;

/** As large as fits, with a width that is a multiple of 8, as printers need it. */
export function logoSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(MAX_LOGO_WIDTH / width, MAX_LOGO_HEIGHT / height, 1);
  return {
    width: Math.max(8, Math.floor((width * scale) / 8) * 8),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

/** Dots (red, green, blue, see-through) into a black and white PBM picture (P4). */
export function toPbm(dots: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const head = new TextEncoder().encode(`P4\n${width} ${height}\n`);
  const pbm = new Uint8Array(head.length + (width / 8) * height);
  pbm.set(head);
  for (let i = 0; i < width * height; i++) {
    const [red = 0, green = 0, blue = 0, seen = 0] = dots.subarray(i * 4, i * 4 + 4);
    const light = 0.299 * red + 0.587 * green + 0.114 * blue;
    // What is see-through is paper.
    const onPaper = 255 - ((255 - light) * seen) / 255;
    if (onPaper < DARK) {
      const at = head.length + (i >> 3);
      pbm[at] = (pbm[at] ?? 0) | (0x80 >> (i & 7));
    }
  }
  return pbm;
}

export const toBase64 = (bytes: Uint8Array) =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
export const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));

/** Fails when the file is no picture that this browser can read. */
export async function pictureToPbm(file: Blob): Promise<string> {
  const picture = await createImageBitmap(file);
  const { width, height } = logoSize(picture.width, picture.height);
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width, height });
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  context.drawImage(picture, 0, 0, width, height);
  return toBase64(toPbm(context.getImageData(0, 0, width, height).data, width, height));
}
