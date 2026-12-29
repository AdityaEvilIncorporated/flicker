import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { incidentsFolder, india, parseFacts, period, report } from './incident.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const NOW = Date.parse('2026-12-30T04:00:00Z');
const temp = mkdtempSync(join(tmpdir(), 'flicker-incident-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe('the time', () => {
  it('is read as India time, and ends now unless told otherwise', () => {
    expect(period(['2026-12-30', '01:00'], NOW)).toEqual({
      from: Date.parse('2026-12-29T19:30:00Z'),
      to: NOW,
    });
    expect(period(['2026-12-30 01:00', '2026-12-30 05:00'], NOW).to).toBe(
      Date.parse('2026-12-29T23:30:00Z'),
    );
    expect(india(Date.parse('2026-12-31T20:00:00Z'))).toBe('01/01/2027 01:30');
  });

  it.each([
    [],
    ['yesterday'],
    ['2026-12-30'],
    ['2026-02-31', '01:00'],
    ['2026-12-29', '24:00'],
    ['2026-12-29', '25:00'],
    ['2026-12-30', '09:31'],
    ['2026-12-30', '05:00', '2026-12-30', '05:00'],
    ['2026-12-30', '01:00', ';', 'id'],
    ['2026-12-30', '01:00\n2'],
  ])('is refused when it makes no sense: %j %j', (...words) => {
    expect(() => period(words, NOW)).toThrow();
  });
});

describe('where it is written', () => {
  it('is never in a git folder, a worktree included', async () => {
    await expect(incidentsFolder(join(ROOT, 'tmp/incidents'))).rejects.toThrow('git');
    mkdirSync(join(temp, 'worktree'));
    writeFileSync(join(temp, 'worktree/.git'), 'gitdir: elsewhere');
    await expect(incidentsFolder(join(temp, 'worktree/a/b'))).rejects.toThrow('git');
    expect(existsSync(join(temp, 'worktree/a'))).toBe(false);
  });
});

describe('the draft', () => {
  const at = { from: NOW - 3_600_000, to: NOW, savedAt: NOW };
  const saved = { problem: '', packed: 10, inside: 'a', outside: 'b' };
  const facts = { clock: String(NOW / 1000), first_line: '1798600000.1' };
  const draft = (more) =>
    report({ ...at, saved, facts, machine: {}, address: '', contact: '', file: 'x.age', ...more });

  it('marks what it does not know, and keeps quiet about what is in order', () => {
    const text = draft();
    expect(text).toMatch(/^DRAFT\. NOT SENT\./);
    expect(text).toContain('Noticed:   [FILL IN: dd/mm/yyyy hh:mm]');
    expect(text).toContain('Public IP:        [FILL IN: the IP address of the server]');
    expect(text).not.toContain('Note:');
    expect(text).not.toMatch(/undefined|NaN|null/);
  });

  it('says what is missing or strange', () => {
    expect(draft({ facts: { ...facts, gaps: '3' } })).toContain('It noted this 3 times');
    expect(draft({ facts: { ...facts, logs_since: String(NOW / 1000 - 60) } })).toContain(
      'only begin at',
    );
    expect(draft({ facts: { ...facts, clock: String(NOW / 1000 - 7200) } })).toContain(
      "The server's clock said",
    );
    expect(draft({ facts: { ...facts, release: 'a', release_started: 'b' } })).toContain(
      'The program runs b, but a is installed',
    );
    expect(draft({ facts: {} })).toContain('no log lines from this time');
    expect(draft({ facts: {} })).not.toMatch(/undefined|NaN|null/);
  });
});

it('reads facts only from the start, and only as printable text', () => {
  const text = '##### facts\nhost=a\u001b[2Jb=c\n##### end of facts\n##### logs\nhost=other\n';
  expect(parseFacts(text)).toEqual({ host: 'a?[2Jb=c' });
  expect(parseFacts(`x\n${text}`)).toEqual({});
});

/** The whole command, with stand-ins for Google and the vault. The logs are made up. */
describe('the command', () => {
  const bin = join(temp, 'bin');
  const home = join(temp, 'home');
  const answer = join(temp, 'answer.gz');
  const marker = 'made-up-guest-0001';
  const from = Math.floor(Date.now() / 1000) - 3600;
  const start = india(from * 1000).replace(/(..)\/(..)\/(....)/, '$3-$2-$1');
  const logs = (end = '##### end, journalctl ended with 0\n') =>
    [
      `##### facts\nclock=${from + 3600}\nhost=practice\nrelease=made-up-1\n`,
      `first_line=${from}.5\nlast_line=${from + 60}.5\n##### end of facts\n##### logs\n`,
      `{"MESSAGE":"${marker}"}\n`.repeat(20_000),
      end,
    ].join('');
  let keys;

  beforeAll(async () => {
    const { generateX25519Identity, identityToRecipient } = await import(
      pathToFileURL(
        createRequire(join(ROOT, 'infra/backup/package.json')).resolve('age-encryption'),
      ).href
    );
    const identity = await generateX25519Identity();
    keys = { identity, recipient: await identityToRecipient(identity) };
    mkdirSync(bin);
    // Answers like the server, and notes how it was called.
    writeFileSync(
      join(bin, 'gcloud'),
      `#!/bin/sh
echo "$*" >>"${temp}/calls"
case "$*" in
  *describe*) echo 'RUNNING,e2-medium,192.0.2.7' ;;
  *) cat >"${temp}/script"; cat "${answer}"; exit "\${SSH_CODE:-0}" ;;
esac
`,
    );
    const items = Object.entries({
      'flicker/backup-public-key': keys.recipient,
      'flicker/backup-private-key': keys.identity,
      'flicker/web-address': 'example.com',
      'flicker/incident-contact': 'A. Person, owner\nMade-up Company',
    }).map(([name, password]) => ({ name, login: { password } }));
    writeFileSync(join(temp, 'vault.json'), JSON.stringify(items));
    writeFileSync(join(bin, 'bw'), `#!/bin/sh\ncat "\${VAULT:-${temp}/vault.json}"\n`);
    for (const name of ['gcloud', 'bw']) chmodSync(join(bin, name), 0o755);
  });
  beforeEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(join(temp, 'calls'), { force: true });
    mkdirSync(home);
  });

  const incident = (args, env = {}) =>
    spawnSync('bash', ['scripts/release/server.sh', 'incident', ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        HOME: home,
        BW_SESSION: 'made-up',
        FLICKER_PROJECT: 'made-up',
        FLICKER_INCIDENTS: '',
        ...env,
      },
    });
  const made = () => {
    const [name] = readdirSync(join(home, 'Flicker/incidents'));
    const dir = join(home, 'Flicker/incidents', name);
    return { dir, files: readdirSync(dir).sort() };
  };

  it('saves the logs encrypted, with a checksum and a draft only the owner can read', () => {
    writeFileSync(answer, gzipSync(logs()));
    const { status, stdout, stderr } = incident([start]);
    expect([status, stderr]).toEqual([0, '']);
    expect(stdout).toContain('Nothing was sent');
    const { dir, files } = made();
    expect(files).toEqual(['logs.txt.gz.age', 'logs.txt.gz.age.sha256', 'report.txt']);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    for (const file of files) expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);

    const bytes = readFileSync(join(dir, 'logs.txt.gz.age'));
    expect(bytes.subarray(0, 21).toString()).toBe('age-encryption.org/v1');
    const sum = createHash('sha256').update(bytes).digest('hex');
    expect(readFileSync(join(dir, 'logs.txt.gz.age.sha256'), 'utf8')).toBe(
      `${sum}  logs.txt.gz.age\n`,
    );
    const text = readFileSync(join(dir, 'report.txt'), 'utf8');
    for (const known of [sum, 'made-up-1', 'practice', '192.0.2.7', 'example.com', 'A. Person']) {
      expect(text).toContain(known);
    }
    expect(text).not.toContain('Note:');
    expect(text + stdout).not.toContain(marker);

    const calls = readFileSync(join(temp, 'calls'), 'utf8');
    expect(calls).toMatch(new RegExp(`sudo bash -s ${Math.floor(from / 60) * 60} \\d{10}\\n`));
    expect(readFileSync(join(temp, 'script'), 'utf8')).toBe(
      readFileSync(join(ROOT, 'scripts/release/incident-collect.sh'), 'utf8'),
    );

    const read = incident(['read', join(dir, 'logs.txt.gz.age')]);
    expect([read.status, read.stderr]).toEqual([0, '']);
    expect(read.stdout === logs()).toBe(true);
    writeFileSync(join(dir, 'logs.txt.gz.age'), Buffer.concat([bytes, Buffer.from('x')]));
    const changed = incident(['read', join(dir, 'logs.txt.gz.age')]);
    expect([changed.status, changed.stdout]).toEqual([1, '']);
    expect(changed.stderr).toContain('does not match its checksum');
  });

  it.each([
    ['the connection breaks', () => gzipSync(logs()).subarray(0, -200), '255'],
    ['only the end is missing', () => gzipSync(logs('')), '0'],
    [
      'the server cannot read a log',
      () => gzipSync(logs('##### end, journalctl ended with 1\n')),
      '0',
    ],
    ['ssh reports a failure', () => gzipSync(logs()), '1'],
  ])('keeps what came, and says so, when %s', (_, bytes, code) => {
    writeFileSync(answer, bytes());
    const { status, stderr } = incident([start], { SSH_CODE: code });
    expect(status).toBe(1);
    expect(stderr).toContain('The logs are NOT complete');
    const { dir, files } = made();
    const file = 'logs-not-complete.txt.gz.age';
    expect(files).toEqual([file, `${file}.sha256`, 'report.txt']);
    expect(readFileSync(join(dir, 'report.txt'), 'utf8')).toContain('The logs are NOT complete');
    expect(incident(['read', join(dir, file)]).stdout).toContain(marker);
  });

  it('still drafts the report when the server does not answer', () => {
    writeFileSync(answer, '');
    const { status, stderr } = incident([start], { SSH_CODE: '255' });
    expect([status, stderr]).toEqual([1, expect.stringContaining('The logs are NOT saved')]);
    const { dir, files } = made();
    expect(files).toEqual(['report.txt']);
    const text = readFileSync(join(dir, 'report.txt'), 'utf8');
    expect(text).toContain('The logs could not be saved');
    expect(text).toContain('192.0.2.7');
    expect(text).not.toContain('Note:');
    expect(text).not.toMatch(/undefined|NaN|null/);
  });

  it('asks the server nothing without a key from the vault', () => {
    writeFileSync(join(temp, 'empty.json'), '[]');
    const { status, stderr } = incident([start], { VAULT: join(temp, 'empty.json') });
    expect([status, stderr]).toEqual([1, expect.stringContaining('not in the vault')]);
    expect(existsSync(join(temp, 'calls'))).toBe(false);
  });
});

it('changes nothing on the server', () => {
  const script = readFileSync(join(ROOT, 'scripts/release/incident-collect.sh'), 'utf8');
  const code = script.replace(/^\s*#.*$/gm, '').replace(/2>&1|[&2]?>\/dev\/null/g, '');
  // No output goes to a file, and no command in it can write one or touch a service.
  expect(code).not.toMatch(/>[^&(]/);
  expect(code).not.toMatch(
    /\b(tee|touch|rm|mv|cp|mkdir|mktemp|install|timedatectl|restart|reload|stop|start|enable|kill)\b(?!-)/,
  );
  expect(code).not.toMatch(/--(rotate|vacuum|flush|sync)/);
});
