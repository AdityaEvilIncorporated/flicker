import { expect, test } from 'vitest';
import { checkName, checkText } from './secrets.mjs';

// Built from parts so this file does not trip the check itself.
const fake = (...parts) => parts.join('');

test.each(['.env', 'apps/api/.env.local', 'deploy/server.pem', '.flicker-session'])(
  'refuses the file %s',
  (path) => expect(checkName(path)).not.toBeNull(),
);

test.each(['.env.example', 'src/env.ts', 'docs/keys.md'])('allows the file %s', (path) =>
  expect(checkName(path)).toBeNull(),
);

test.each([
  ['private key', fake('-----BEGIN RSA ', 'PRIVATE KEY-----')],
  ['GitHub token', fake('gh', 'p_', 'a'.repeat(36))],
  ['Google API key', fake('AI', 'za', 'b'.repeat(35))],
  ['password in an address', fake('postgres://app:', 'hunter22@', 'db.example.com/x')],
  ['secret value', fake('BETTER_AUTH_', 'SECRET=', '0123456789abcdef'.repeat(4))],
])('finds a %s', (what, text) => {
  expect(checkText(`first line\n${text}`)).toContainEqual({ line: 2, what });
});

test.each([
  'BETTER_AUTH_SECRET=replace-me',
  'const token = process.env.API_TOKEN;',
  'postgres://postgres:postgres@127.0.0.1:5432/app',
  'postgres://app:$PASSWORD@db.example.com/x',
  'TOKEN: ${{ secrets.GITHUB_TOKEN }}',
])('allows %s', (text) => expect(checkText(text)).toEqual([]));

test('never repeats the value it found', () => {
  const value = fake('gh', 'p_', 'c'.repeat(36));
  expect(JSON.stringify(checkText(value))).not.toContain(value);
});
