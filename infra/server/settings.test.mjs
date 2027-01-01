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
  // Stands in for the password vault. Its search also finds longer names, as the real one does.
  writeFileSync(
    join(folder, 'bw'),
    `#!/bin/sh
[ -z "$VAULT_FAILS" ] || case "$4" in *"$VAULT_FAILS"*) exit "$VAULT_CODE" ;; esac
case "$1 $2" in
  'list items') jq -c --arg s "$4" 'map(select(.name | contains($s)))' "$VAULT" ;;
  'get template') echo '{}' ;;
  'encode ') cat ;;
  'create item') item=$(cat); jq -c --argjson i "$item" '. + [$i]' "$VAULT" > "$VAULT.new" && mv "$VAULT.new" "$VAULT" ;;
  *) exit 9 ;;
esac
`,
  );
  chmodSync(join(folder, 'bw'), 0o755);
  const vaultFile = join(folder, 'vault.json');
  const fill = (items) =>
    writeFileSync(
      vaultFile,
      JSON.stringify(
        Object.entries(items).map(([name, password]) => ({ name, login: { password } })),
      ),
    );
  const ALL = {
    'flicker/auth': 'made-up',
    'flicker/brevo-key': 'made-up',
    'flicker/brevo-sender': 'made-up',
    'flicker/tunnel-preview': 'of-the-preview',
    'flicker/tunnel': 'of-the-real-one',
    'flicker/backup-public-key': 'made-up',
  };
  const env = {
    PATH: `${folder}:${process.env.PATH}`,
    BW_SESSION: 'made-up',
    VAULT: vaultFile,
    SITE_NAME: 'My Cafe',
    FLICKER_PROJECT: 'made-up',
  };
  const release = ['optional', 'settings'].map((name) => take('scripts/release/server.sh', name));
  const send = (more = {}) =>
    bash(`set -euo pipefail\n${release.join('\n')}\nsettings`, [], { ...env, ...more });
  const settings = (base) => {
    fill({ ...ALL, 'flicker/web-address': base });
    return send();
  };
  const secret = (input, ...args) =>
    spawnSync('sh', ['scripts/secret.sh', ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      input,
      env: { ...process.env, ...env },
    });

  it('makes the addresses from the bare name, and the server accepts every value', () => {
    const { status, stdout } = settings('example.com');
    expect(status).toBe(0);
    const lines = stdout.trim().split('\n');
    expect(lines).toContain('FLICKER_AUTH_BASE_URL=https://app.example.com');
    expect(lines).toContain('BREVO_SENDER_NAME=My Cafe');
    expect(lines).toContain('TUNNEL_TOKEN=of-the-real-one');
    const check = `${take('infra/server/flicker.sh', 'allowed')}\nallowed "\${1%%=*}" "\${1#*=}"`;
    expect(lines.filter((line) => bash(check, [line]).status !== 0)).toEqual([]);
  });

  const PAY = {
    'flicker/razorpay-live-id': 'rzp_live_madeup123',
    'flicker/razorpay-live-secret': 'made-up',
    'flicker/razorpay-live-webhook': 'made-up',
  };
  const base = { 'flicker/web-address': 'example.com' };

  it('sends the three payment values when they are there, and never the test ones', () => {
    fill({ ...ALL, ...base, 'flicker/razorpay-test-id': 'rzp_test_madeup123' });
    const without = send();
    expect(without.status).toBe(0);
    expect(without.stdout).not.toContain('RAZORPAY');
    expect(without.stderr).toContain('nobody can pay online');
    fill({ ...ALL, ...base, ...PAY });
    const { status, stdout } = send();
    expect(status).toBe(0);
    const lines = stdout.trim().split('\n');
    expect(lines).toContain('RAZORPAY_KEY_ID=rzp_live_madeup123');
    expect(lines.filter((line) => line.startsWith('RAZORPAY_'))).toHaveLength(3);
    const check = `${take('infra/server/flicker.sh', 'allowed')}\nallowed "\${1%%=*}" "\${1#*=}"`;
    expect(lines.filter((line) => bash(check, [line]).status !== 0)).toEqual([]);
  });

  it('says at the end whether the payment keys went with them, and never prints one', () => {
    const last = `${release.join('\n')}\n${take('scripts/release/server.sh', 'about_payments')}`;
    const say = () => bash(`set -euo pipefail\n${last}\nabout_payments "$(settings)"`, [], env);
    fill({ ...ALL, ...base });
    expect(say().stderr).toContain('ATTENTION: WITHOUT the Razorpay keys');
    fill({ ...ALL, ...base, ...PAY });
    const { stdout, stderr } = say();
    expect(stdout.trim()).toBe('With the Razorpay keys.');
    expect(stderr).toBe('');
  });

  it.each(['rzp_test_madeup123', 'made-up'])('sends nothing with %s as the live key', (id) => {
    fill({ ...ALL, ...base, ...PAY, 'flicker/razorpay-live-id': id });
    const { status, stdout, stderr } = send();
    expect(status).not.toBe(0);
    expect(stdout).toBe('');
    expect(stderr).toContain('not a live key');
    expect(stderr).not.toContain(id);
  });

  it.each([1, 4])('sends nothing when the vault fails with %i on payment values', (code) => {
    fill({ ...ALL, ...base });
    const { status, stdout, stderr } = send({ VAULT_FAILS: 'razorpay', VAULT_CODE: `${code}` });
    expect(status).not.toBe(0);
    expect(stdout).toBe('');
    expect(stderr).toContain('could not be read');
  });

  const WHATSAPP = {
    'flicker/whatsapp-business-id': '200000001',
    'flicker/whatsapp-number-id': '100000001',
    'flicker/whatsapp-token': 'made-up',
    'flicker/whatsapp-app-secret': 'made-up',
    'flicker/whatsapp-verify': 'made-up',
    'flicker/whatsapp-guest-key': 'c'.repeat(64),
  };

  it('sends the WhatsApp values when they are there, with the address for the links', () => {
    fill({ ...ALL, ...base });
    const without = send();
    expect(without.status).toBe(0);
    expect(without.stdout).not.toContain('WHATSAPP');
    fill({ ...ALL, ...base, ...WHATSAPP });
    const { status, stdout } = send();
    expect(status).toBe(0);
    const lines = stdout.trim().split('\n');
    expect(lines.filter((line) => line.startsWith('WHATSAPP_')).sort()).toEqual([
      'WHATSAPP_APP_SECRET=made-up',
      'WHATSAPP_BUSINESS_ID=200000001',
      `WHATSAPP_GUEST_KEY=${'c'.repeat(64)}`,
      'WHATSAPP_LINKS=https://order.example.com',
      'WHATSAPP_NUMBER_ID=100000001',
      'WHATSAPP_TOKEN=made-up',
      'WHATSAPP_VERIFY_TOKEN=made-up',
    ]);
    const check = `${take('infra/server/flicker.sh', 'allowed')}\nallowed "\${1%%=*}" "\${1#*=}"`;
    expect(lines.filter((line) => bash(check, [line]).status !== 0)).toEqual([]);
  });

  it.each(Object.keys(WHATSAPP))('sends nothing when only %s is missing', (name) => {
    const all = { ...ALL, ...base, ...WHATSAPP };
    fill(Object.fromEntries(Object.entries(all).filter(([key]) => key !== name)));
    const { status, stdout } = send();
    expect(status).not.toBe(0);
    expect(stdout).toBe('');
  });

  it.each(Object.keys(PAY))('sends nothing when only %s is missing', (name) => {
    const all = { ...ALL, ...base, ...PAY };
    fill(Object.fromEntries(Object.entries(all).filter(([key]) => key !== name)));
    const { status, stdout } = send();
    expect(status).not.toBe(0);
    expect(stdout).toBe('');
  });

  it.each([
    'https://example.com',
    'example.com/',
    'example',
    'Example.com',
    'a b.com',
    '.com',
    'example.com:443',
  ])('refuses %j as the web address, and sends nothing', (base) => {
    const { status, stdout, stderr } = settings(base);
    expect(status).not.toBe(0);
    expect(stdout).toBe('');
    expect(stderr).toContain('flicker/web-address in the vault must be only the name');
  });

  it.each(Object.keys(ALL).filter((name) => name !== 'flicker/tunnel-preview'))(
    'sends nothing without %s',
    (name) => {
      const all = { ...ALL, 'flicker/web-address': 'example.com' };
      fill(Object.fromEntries(Object.entries(all).filter(([key]) => key !== name)));
      const { status, stdout, stderr } = send();
      expect(status).not.toBe(0);
      expect(stdout).toBe('');
      expect(stderr).toContain(`not in the vault: ${name}`);
    },
  );

  it('saves next to a longer name, and never over the same one', () => {
    fill({ 'flicker/tunnel-preview': 'old' });
    expect(secret('new', 'put', 'flicker/tunnel').status).toBe(0);
    expect(secret('', 'get', 'flicker/tunnel').stdout.trim()).toBe('new');
    expect(secret('', 'get', 'flicker/tunnel-preview').stdout.trim()).toBe('old');
    expect(secret('other', 'put', 'flicker/tunnel').stderr).toContain('exists');
    expect(secret('', 'get', 'flicker/tunnel').stdout.trim()).toBe('new');
  });

  it('gives nothing when it cannot be sure', () => {
    const items = [
      { name: 'a/note', notes: 'text' },
      { name: 'a/twice', login: { password: 'one' } },
      { name: 'a/twice', login: { password: 'two' } },
    ];
    writeFileSync(vaultFile, JSON.stringify(items));
    // Its own code, so that a script can tell "not there" from every other failure.
    for (const [name, code] of [
      ['a/note', 1],
      ['a/twice', 1],
      ['a/missing', 4],
      ['a/', 4],
    ]) {
      const { status, stdout } = secret('', 'get', name);
      expect([name, status, stdout]).toEqual([name, code, '']);
    }
    // The vault does not answer: that must not look like "not there yet".
    rmSync(vaultFile);
    expect(secret('x', 'put', 'a/new').status).not.toBe(0);
    expect(secret('', 'put', 'a/new').status).not.toBe(0);
  });
});
