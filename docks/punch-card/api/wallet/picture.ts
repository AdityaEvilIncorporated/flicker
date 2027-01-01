import { crc32, deflateSync } from 'node:zlib';
import type { Theme } from '../../db/schema';

/**
 * The card's stamps as a picture, because a pass shows none of our screens. Drawn here from sums, so that
 * it needs no library. The same seals as in `ui/look.tsx`.
 */

type Rgb = readonly [number, number, number];
/** The light colours of `packages/ui/src/theme.css`. A pass has no dark ones. */
const COLOURS: Record<Theme, { readonly paper: Rgb; readonly ink: Rgb }> = {
  plain: { paper: [0xff, 0xff, 0xff], ink: [0x16, 0x19, 0x17] },
  leaf: { paper: [0x17, 0x60, 0x3a], ink: [0xff, 0xff, 0xff] },
  spice: { paper: [0xff, 0xe9, 0xb0], ink: [0x43, 0x2b, 0x00] },
  night: { paper: [0x1f, 0x24, 0x22], ink: [0xf6, 0xf7, 0xf6] },
};
export const paperOf = (theme: Theme): string =>
  `#${COLOURS[theme].paper.map((n) => n.toString(16).padStart(2, '0')).join('')}`;

/** How much of a pixel lies inside, from its distance to the edge. Negative is inside. */
const cover = (distance: number) => Math.min(Math.max(0.5 - distance, 0), 1);
const toLine = (x: number, y: number, ax: number, ay: number, bx: number, by: number) => {
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0), 1);
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};
const toBox = (x: number, y: number, cx: number, cy: number, w: number, h: number) =>
  Math.max(Math.abs(x - cx) - w / 2, Math.abs(y - cy) - h / 2);

/** Ink at a point, 0 to 1. `x` and `y` are from the middle, and `r` is half the place's width. */
type Drawn = (x: number, y: number, r: number) => number;

/** Each stamp is put down at its own angle. */
const TILTS = [-9, 5, -3, 11, -6, 8, -12, 3];
const seal =
  (place: number): Drawn =>
  (x0, y0, r) => {
    const turn = ((TILTS[place % TILTS.length] ?? 0) * Math.PI) / 180;
    const x = x0 * Math.cos(turn) + y0 * Math.sin(turn);
    const y = y0 * Math.cos(turn) - x0 * Math.sin(turn);
    const far = Math.hypot(x, y);
    const edge = r * (0.87 + 0.11 * Math.abs(Math.cos(8 * Math.atan2(y, x))));
    const ring = cover(Math.abs(far - r * 0.72) - r * 0.025);
    const tick = Math.min(
      toLine(x, y, -0.34 * r, 0.05 * r, -0.09 * r, 0.3 * r),
      toLine(x, y, -0.09 * r, 0.3 * r, 0.37 * r, -0.25 * r),
    );
    return cover(far - edge) * (1 - Math.max(ring, cover(tick - r * 0.085)));
  };
const DASHES = 14;
const empty: Drawn = (x, y, r) => {
  const along = ((Math.atan2(y, x) / (2 * Math.PI) + 1) * DASHES) % 1;
  const gap = ((Math.abs(along - 0.5) - 0.3) * 2 * Math.PI * r * 0.9) / DASHES;
  return cover(Math.max(Math.abs(Math.hypot(x, y) - r * 0.9) - r * 0.035, gap));
};
/** The last place: a present. */
const present: Drawn = (x, y, r) => {
  const line = r * 0.045;
  const edges = [
    Math.abs(toBox(x, y, 0, 0.2 * r, 0.7 * r, 0.5 * r)),
    Math.abs(toBox(x, y, 0, -0.12 * r, 0.86 * r, 0.2 * r)),
    toLine(x, y, 0, -0.22 * r, 0, 0.45 * r),
    Math.abs(Math.hypot(x + 0.15 * r, y + 0.36 * r) - 0.14 * r),
    Math.abs(Math.hypot(x - 0.15 * r, y + 0.36 * r) - 0.14 * r),
  ];
  return Math.max(empty(x, y, r), cover(Math.min(...edges) - line));
};

/** Steps between paper and ink, so that one byte is enough for a point. */
const SHADES = 63;
function png(theme: Theme, width: number, height: number, inkAt: (x: number, y: number) => number) {
  const { paper, ink } = COLOURS[theme];
  const points = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      points[y * (width + 1) + x + 1] = Math.round(inkAt(x + 0.5, y + 0.5) * SHADES);
    }
  }
  const palette = Array.from({ length: SHADES + 1 }, (_, i) =>
    paper.map((from, n) => Math.round(from + (((ink[n] ?? 0) - from) * i) / SHADES)),
  );
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
    const [size, check] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, check]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  // Eight bits for each point, which names a colour of the palette.
  head.set([8, 3, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('PLTE', Buffer.from(palette.flat())),
    chunk('IDAT', deflateSync(points)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const [WIDTH, HEIGHT] = [1032, 812];
const EDGE = 56;
/** As wide as Google shows it at the front of a pass. */
export function stampsPicture(theme: Theme, needed: number, stamps: number): Buffer {
  const [wide, high] = [WIDTH - 2 * EDGE, HEIGHT - 2 * EDGE];
  // The number of columns that leaves the stamps largest.
  let [columns, side] = [1, 0];
  for (let c = 1; c <= needed; c += 1) {
    const size = Math.min(wide / c, high / Math.ceil(needed / c));
    if (size > side) [columns, side] = [c, size];
  }
  const left = (WIDTH - columns * side) / 2;
  const top = (HEIGHT - Math.ceil(needed / columns) * side) / 2;
  const places = Array.from({ length: needed }, (_, i) =>
    i < stamps ? seal(i) : i === needed - 1 ? present : empty,
  );
  return png(theme, WIDTH, HEIGHT, (x, y) => {
    const [column, row] = [Math.floor((x - left) / side), Math.floor((y - top) / side)];
    if (column < 0 || column >= columns || row < 0) return 0;
    const draw = places[row * columns + column];
    if (draw === undefined) return 0;
    return draw(x - left - (column + 0.5) * side, y - top - (row + 0.5) * side, side * 0.46);
  });
}

const LOGO = 660;
/** One seal. Google cuts a circle out of it, so it keeps away from the edge. */
export const logoPicture = (theme: Theme): Buffer =>
  png(theme, LOGO, LOGO, (x, y) => seal(7)(x - LOGO / 2, y - LOGO / 2, LOGO * 0.34));
