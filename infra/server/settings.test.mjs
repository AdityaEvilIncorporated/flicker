import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** One function out of a script, so that it can be tried without a server or an owner. */
function take(script, name) {
  const found = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, 'm').exec(
    readFileSync(join(ROOT, script), 'utf8'),
  );
  if (!found) throw new Error(`${name} is not in ${script}`);
  return found[0];
}
const bash = (script, args = [], env = {}) =>
  spawnSync('bash', ['-c', script, 'test', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });

describe('values the server accepts', () => {
  const check = `${take('infra/server/flicker.sh', 'allowed')}\nallowed "$1" "$2"`;
  const allowed = (name, value) => bash(check, [name, value]).status === 0;

  it.each(['Flicker', 'My Cafe', 'Cafe No. 1', 'Tea + Toast', 'A'])('a sender name: %s', (name) => {
    expect(allowed('BREVO_SENDER_NAME', name)).toBe(true);
  });

  it.each([
    '',
    ' ',
    ' Cafe',
    'Cafe ',
    '-n',
    'A $(id)',
    'A `id`',
    'A;id',
    'A|id',
    'A&id',
    'A>b',
    'A"b',
    "A'b",
    'A\\b',
    'A\nNODE_OPTIONS=x',
    'A\tb',
    'A#b',
    'A=b',
    'A*',
    'A!',
  ])('not a sender name: %j', (name) => {
    expect(allowed('BREVO_SENDER_NAME', name)).toBe(false);
  });

  it('allows a space only in the sender name', () => {
    expect(allowed('BREVO_API_KEY', 'one two')).toBe(false);
    expect(allowed('BREVO_API_KEY', 'xkeysib-1_a')).toBe(true);
  });
});

describe('settings the owner sends', () => {
  const folder = mkdtempSync(join(tmpdir(), 'flicker-settings-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  // Stands in for the password vault: every secret is `made-up`, the address is the one given.
  const vault = join(folder, 'bw');
  writeFileSync(
    vault,
    '#!/bin/sh\n[ "$3" = flicker/public ] && echo "$BASE_NAME" || echo made-up\n',
  );
  chmodSync(vault, 0o755);
  const settings = (base, name = 'My Cafe') =>
    bash(`set -euo pipefail\n${take('scripts/release/server.sh', 'settings')}\nsettings`, [], {
      PATH: `${folder}:${process.env.PATH}`,
      BW_SESSION: 'made-up',
      BASE_NAME: base,
      SITE_NAME: name,
      FLICKER_PROJECT: 'made-up',
    });

  it('makes the addresses from the bare name, and the server accepts every value', () => {
    const { status, stdout } = settings('example.com');
    expect(status).toBe(0);
    const lines = stdout.trim().split('\n');
    expect(lines).toContain('FLICKER_AUTH_BASE_URL=https://app.example.com');
    expect(lines).toContain('BREVO_SENDER_NAME=My Cafe');
    const check = `${take('infra/server/flicker.sh', 'allowed')}\nallowed "\${1%%=*}" "\${1#*=}"`;
    expect(lines.filter((line) => bash(check, [line]).status !== 0)).toEqual([]);
  });

  it.each([
    'https://example.com',
    'example.com/',
    'example',
    'Example.com',
    'a b.com',
    '.com',
    'example.com:443',
    '',
  ])('refuses %j as the web address, and sends nothing', (base) => {
    const { status, stdout, stderr } = settings(base);
    expect(status).not.toBe(0);
    expect(stdout).toBe('');
    expect(stderr).toContain('flicker/public in the vault must be only the name');
  });
});
