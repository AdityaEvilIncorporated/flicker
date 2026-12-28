import { expect, test } from 'vitest';
import { checkHistory, checkName, checkText } from './secrets.mjs';

// Built from parts so this file does not trip the check itself.
const fake = (...parts) => parts.join('');

test.each([
  '.env',
  'apps/api/.env.local',
  'deploy/server.pem',
  '.flicker-session',
  '.dev.vars',
  'prod.env',
  'id_ed25519',
])('refuses the file %s', (path) => expect(checkName(path)).not.toBeNull());

test.each(['.env.example', 'src/env.ts', 'docs/keys.md'])('allows the file %s', (path) =>
  expect(checkName(path)).toBeNull(),
);

test.each([
  ['private key', fake('-----BEGIN RSA ', 'PRIVATE KEY-----')],
  ['GitHub token', fake('gh', 'p_', 'a'.repeat(36))],
  ['Google key', fake('AI', 'za', 'b'.repeat(35))],
  ['Brevo key', fake('xsmtp', 'sib-', 'ab12'.repeat(10))],
  ['signed token', fake('--token ey', 'J', 'hbGciOi1'.repeat(5))],
  ['password in an address', fake('postgres://app:', 'hunter22@', 'db.flicker.in/x')],
  ['secret value', fake('const pass', "word = 'Hunter2!xyzQ9';")],
  ['secret value', fake('"client_sec', 'ret": "a1b2c3d4e5f6g7"')],
  ['secret value', fake('process.env.AUTH_SEC', "RET ?? 'a1b2c3d4e5f6g7'")],
  ['secret value', fake('DB_PASS', 'WORD=Hunter2!xyz')],
  ['secret value', fake('BETTER_AUTH_', 'SECRET=', '0123456789abcdef'.repeat(4))],
])('finds a %s', (what, text) => {
  expect(checkText(`first line\n${text}`)).toContainEqual({ line: 2, what });
});

test.each([
  'BETTER_AUTH_SECRET=replace-me',
  'const token = process.env.API_TOKEN;',
  'postgres://postgres:postgres@127.0.0.1:5432/app',
  'postgres://app:$PASSWORD@db.example.com/x',
  'const TOKEN = createSessionTokenForRestaurant(x2);',
  "RESET_PASSWORD: 'errors/reset-password-link-expired',",
  '- Forgot Password: `b2_forgot_password_mobile_390`',
  'class="sk-loading-placeholder-shimmer-animation"',
  'postgres://user:password@example.com/db',
  'TOKEN: ${{ secrets.GITHUB_TOKEN }}',
])('allows %s', (text) => expect(checkText(text)).toEqual([]));

test('never repeats the value it found', () => {
  const value = fake('gh', 'p_', 'c'.repeat(36));
  expect(JSON.stringify(checkText(value))).not.toContain(value);
});

test('a marked line is allowed', () => {
  expect(checkText(fake('DB_PASS', 'WORD=Hunter2!xyz # secret-check: allow'))).toEqual([]);
});

test('finds a secret in an old commit, even if a later one removed it', () => {
  const line = fake('DB_PASS', 'WORD=Hunter2!xyz');
  const log = [
    'commit bbbbbbbbbbbbbbbb',
    'diff --git a/x b/x',
    '--- a/x',
    '+++ b/x',
    '@@ -1 +0,0 @@',
    `-${line}`,
    'commit aaaaaaaaaaaaaaaa',
    'diff --git a/x b/x',
    '--- /dev/null',
    '+++ b/x',
    '@@ -0,0 +1 @@',
    `+${line}`,
  ].join('\n');
  expect(checkHistory(log)).toEqual(['aaaaaaaaaa x: secret value']);
});
