import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const css = readFileSync(new URL('./theme.css', import.meta.url), 'utf8');

/** The colours a selector sets, taken from the stylesheet itself. */
function colours(selector: string): Record<string, string> {
  const at = css.indexOf(selector);
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  return Object.fromEntries(
    [...body.matchAll(/--ui-([a-z-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]),
  );
}

function light(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: string, two: string): number {
  const [a = 0, b = 0] = [light(one), light(two)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

const plain = colours(':root {');
const plainDark = colours(":root[data-theme='dark'] {");
const looks = {
  plain,
  'plain, dark phone': plainDark,
  warm: { ...plain, ...colours("[data-look='warm'] {") },
  'warm, dark phone': {
    ...plainDark,
    ...colours(":root[data-theme='dark'][data-look='warm'],"),
  },
  dark: { ...plainDark, ...colours(":root[data-look='dark'][data-look='dark'],") },
};

/** Words and what they stand on. */
const PAIRS = [
  ['on-surface', 'surface'],
  ['on-surface', 'surface-bright'],
  ['on-surface-variant', 'surface'],
  ['on-surface-variant', 'surface-bright'],
  ['primary', 'surface'],
  ['primary', 'surface-bright'],
  ['on-primary', 'primary'],
  ['on-primary-container', 'primary-container'],
  ['on-secondary-container', 'secondary-container'],
  ['inverse-on-surface', 'inverse-surface'],
] as const;

describe.each(Object.entries(looks))('the %s look', (_name, look) => {
  test.each(PAIRS)('%s can be read on %s', (words, ground) => {
    expect(contrast(look[words] ?? '', look[ground] ?? '')).toBeGreaterThanOrEqual(4.5);
  });
});
