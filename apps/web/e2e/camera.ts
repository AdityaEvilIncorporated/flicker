import { writeFile } from 'node:fs/promises';
import { encode } from 'uqr';

const WIDTH = 640;
const HEIGHT = 480;
const SCALE = 5;

/** The squares of one code, true for dark. */
type Squares = readonly (readonly boolean[])[];

/** A film for Chromium's pretend camera: these codes in turn on a grey table, over and over. */
export const filmCodes = (path: string, codes: readonly string[]) =>
  filmSquares(
    path,
    codes.map((code) => encode(code, { ecc: 'M', border: 4 }).data),
  );

/** The same, of codes as they were drawn on another screen. */
export async function filmSquares(path: string, codes: readonly Squares[]): Promise<void> {
  const parts = [Buffer.from(`YUV4MPEG2 W${WIDTH} H${HEIGHT} F5:1 Ip A1:1 C420\n`)];
  for (const data of codes) {
    const size = data.length;
    const light = Buffer.alloc(WIDTH * HEIGHT, 120);
    const left = Math.floor((WIDTH - size * SCALE) / 2);
    const top = Math.floor((HEIGHT - size * SCALE) / 2);
    for (let y = 0; y < size * SCALE; y++) {
      for (let x = 0; x < size * SCALE; x++) {
        const dark = data[Math.floor(y / SCALE)]?.[Math.floor(x / SCALE)] === true;
        light[(top + y) * WIDTH + left + x] = dark ? 40 : 225;
      }
    }
    const colour = Buffer.alloc((WIDTH * HEIGHT) / 2, 128);
    // Three pictures each, so 0.6 seconds, as on the screen.
    for (let n = 0; n < 3; n++) parts.push(Buffer.from('FRAME\n'), light, colour);
  }
  await writeFile(path, Buffer.concat(parts));
}

export const cameraArgs = (film: string) => [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  `--use-file-for-fake-video-capture=${film}`,
];
