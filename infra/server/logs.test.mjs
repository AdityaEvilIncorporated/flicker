import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const SCRIPT = read('./flicker.sh');
const CONF = Object.fromEntries(
  read('./journald.conf')
    .split('\n')
    .filter((line) => /^\w+=/.test(line))
    .map((line) => line.split('=')),
);
const take = (name) => {
  const found = new RegExp(`^${name}\\(\\) (\\{\\n[\\s\\S]*?^\\}|\\{.*\\}$)`, 'm').exec(SCRIPT);
  if (!found) throw new Error(`${name} is not there`);
  return found[0];
};

/** The check on a server whose logs take `used` GB and whose disk has `free` GB left. */
const check = (used, free) => {
  const { status, stdout } = spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail
      GB=$((1024 * 1024 * 1024)); JOURNAL=x; JOURNAL_CONF=infra/server/journald.conf
      die() { exit 1; }
      df() { echo Avail; numfmt --from=iec ${free}G; }
      journalctl() { echo "removed: $*"; }
      touch() { echo quiet; }
      ${take('journal_limit')}
      ${take('check_logs')}
      journal_used() { numfmt --from=iec ${used}G; }
      check_logs`,
    ],
    { cwd: new URL('../..', import.meta.url), encoding: 'utf8' },
  );
  return { status, removed: /vacuum-size=(\d+)/.exec(stdout)?.[1], quiet: /quiet/.test(stdout) };
};

it('keeps the last line of a file for 180 days too', () => {
  expect(CONF.MaxFileSec).toBe('1week');
  expect(parseInt(CONF.MaxRetentionSec) - 7).toBeGreaterThanOrEqual(180);
  // Enough files for the size, and for one a week for each of several people who signed in.
  const files = (parseInt(CONF.SystemMaxUse) * 1024) / parseInt(CONF.SystemMaxFileSize);
  expect(Number(CONF.SystemMaxFiles)).toBeGreaterThan(files + 10 * 28);
});

it('is quiet while there is room', () => {
  expect(check(0.1, 15)).toEqual({ status: 0, removed: undefined, quiet: true });
  expect(check(5.4, 9)).toEqual({ status: 0, removed: undefined, quiet: true });
});

it('tells someone before the size limit, or a full disk, cuts the 180 days short', () => {
  expect(check(5.6, 9)).toEqual({ status: 1, removed: undefined, quiet: false });
  expect(check(1, 4.4)).toEqual({ status: 1, removed: undefined, quiet: false });
  expect(check(1, 3)).toEqual({ status: 1, removed: undefined, quiet: false });
});

it('gives the last of the disk to the database', () => {
  const GB = 1024 ** 3;
  const { removed, quiet } = check(3, 1.5);
  expect([Number(removed), quiet]).toEqual([2.5 * GB, false]);
  expect(check(0.5, 1).removed).toBe('1');
});

/** Whether journald keeps a line of the tunnel program. The pattern after ~ is one to leave out. */
const keeps = (line) => {
  const patterns = [
    ...read('./systemd/flicker-tunnel.service').matchAll(/^LogFilterPatterns=(.*)$/gm),
  ];
  expect(patterns.map(([, pattern]) => pattern[0])).toEqual(['~']);
  return !new RegExp(patterns[0][1].slice(1)).test(line);
};

// Real lines of the tunnel program, from a practice machine, with a made-up code.
it('leaves out the address of a failed request, which can hold a table code', () => {
  const at = 'http://flicker.internal/api/public/TESTCODE1';
  expect(
    keeps(`ERR Request failed error="Unable to reach" connIndex=0 dest=${at}/docks/menu type=http`),
  ).toBe(false);
  expect(
    keeps(`ERR Request failed error="Incoming request ended" connIndex=0 dest=${at} type=ws`),
  ).toBe(false);
  expect(
    keeps(`ERR Request failed error="parse \\"${at}/%zz\\": invalid URL escape" type=http`),
  ).toBe(false);
});

it.each([
  'ERR  error="Unable to reach the origin service. The service may be down or it may not be responding to traffic from cloudflared: dial tcp 127.0.0.1:3000: connect: connection refused" connIndex=0 originService=http://127.0.0.1:3000',
  'ERR Request failed error="unable to dial tcp to origin 127.0.0.1:3000" connIndex=0 dest=127.0.0.1:3000 type=tcp',
  'ERR Serve tunnel error error="accept stream listener error: failed to accept QUIC stream: timeout: no recent network activity" connIndex=0',
  'ERR Failed to dial a quic connection error="failed to dial to edge with quic: timeout: no recent network activity"',
  'INF Registered tunnel connection connIndex=0 location=practice protocol=quic',
  'INF precheck component="Cloudflare API" status=fail target=api.cloudflare.com:443',
])('keeps what says that something is wrong: %s', (line) => {
  expect(keeps(line)).toBe(true);
});
