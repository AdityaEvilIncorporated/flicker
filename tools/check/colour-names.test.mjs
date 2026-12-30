import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// The theme removes Tailwind's own colours, so a class such as text-red-800 draws nothing at all.
const STOCK =
  /\b(?:text|bg|border(?:-[trblxy])?|fill|stroke|ring|outline|divide|accent|caret|decoration|shadow|from|via|to)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g;

test('no class names a colour that the theme does not have', () => {
  const root = new URL('../../', import.meta.url);
  const files = execFileSync('git', ['ls-files', '-z', '*.tsx', '*/ui/*.ts', 'apps/*/src/*.ts'], {
    cwd: root,
    encoding: 'utf8',
  });
  const found = files
    .split('\0')
    .filter(Boolean)
    .flatMap((file) =>
      [...readFileSync(new URL(file, root), 'utf8').matchAll(STOCK)].map((m) => `${file}: ${m[0]}`),
    );
  expect(found).toEqual([]);
  expect('text-red-800'.match(STOCK)).toHaveLength(1);
});
