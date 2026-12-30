import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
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
import { incidentsFolder, india, lineCounter, parseFacts, period, report } from './incident.mjs';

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
  const lines = { entries: 2, missing: 0, unnumbered: 0, first: NOW - 9e5, last: NOW };
  const saved = { problem: '', packed: 10, inside: 'a', outside: 'b', lines };
  const facts = { clock: String(NOW / 1000), gaps: '0' };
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
    const none = { ...saved, lines: { ...lines, entries: 0 } };
    expect(draft({ saved: none })).toContain('no log lines from this time');
    // Not known is neither none nor zero.
    expect(draft({ facts: {} })).not.toContain('no log lines');
    expect(draft({ facts: {} })).toContain('could not be read');
    expect(draft({ saved: { ...saved, lines: { ...lines, missing: 7 } } })).toContain(
      '7 are missing',
    );
    expect(draft({ facts: {} })).not.toMatch(/undefined|NaN|null/);
  });
});

it('reads facts only from the start, and only as printable text', () => {
  const text = '##### facts\nhost=a\u001b[2Jb=c\n##### end of facts\n##### logs\nhost=other\n';
  expect(parseFacts(text)).toEqual({ host: 'a?[2Jb=c' });
  expect(parseFacts(`x\n${text}`)).toEqual({});
});

describe('missing lines', () => {
  const line = (number, id = 'a', message = 'x') =>
    `{"MESSAGE":${JSON.stringify(message)},"__SEQNUM":"${number}","__SEQNUM_ID":"${id}","__REALTIME_TIMESTAMP":"${number}000"}\n`;
  const count = (text, size = 7) => {
    const counter = lineCounter();
    for (let i = 0; i < text.length; i += size) counter.add(text.slice(i, i + size));
    return counter.result();
  };

  it('show as numbers that are not there, for each run of numbers by itself', () => {
    expect(count(line(5) + line(7) + line(6) + line(900, 'b'))).toEqual({
      ...{ entries: 4, missing: 0, unnumbered: 0 },
      ...{ first: 5, last: 900 },
    });
    expect(count(line(5) + line(9) + line(1, 'b') + line(3, 'b')).missing).toBe(4);
  });

  it('cannot be hidden by what a program writes', () => {
    const forged = '","__SEQNUM":"6","__SEQNUM_ID":"a"}\n{"__SEQNUM":"6"';
    expect(count(line(5, 'a', forged) + line(7))).toMatchObject({ entries: 2, missing: 1 });
  });

  it('are not ruled out when lines have no number', () => {
    expect(count('{"MESSAGE":"x"}\n')).toMatchObject({ entries: 1, unnumbered: 1 });
  });
});

/** The whole command, with stand-ins for Google and the vault. The logs are made up. */
describe('the command', () => {
  const bin = join(temp, 'bin');
  const home = join(temp, 'home');
  const answer = join(temp, 'answer.gz');
  const marker = 'made-up-guest-0001';
  const from = Math.floor(Date.now() / 1000) - 3600;
  const start = india(from * 1000).replace(/(..)\/(..)\/(....)/, '$3-$2-$1');
  const line = (_, i) =>
    `{"MESSAGE":"${marker} ${randomBytes(20).toString('hex')}","__SEQNUM":"${i + 1}","__SEQNUM_ID":"a","__REALTIME_TIMESTAMP":"${from + i}000000"}\n`;
  const all = Array.from({ length: 5000 }, line);
  const logs = (end = '##### end, journalctl ended with 0\n', lines = all) =>
    [
      `##### facts\nclock=${from + 3600}\nhost=practice\nrelease=made-up-1\n`,
      'gaps=0\n##### end of facts\n##### logs\n',
      ...lines,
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
  *) cat >"${temp}/script"; cat "${answer}"; [ -z "$HANG" ] || sleep 60; exit "\${SSH_CODE:-0}" ;;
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
    for (const name of ['calls', 'script']) rmSync(join(temp, name), { force: true });
    mkdirSync(home);
  });

  const settings = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    BW_SESSION: 'made-up',
    FLICKER_PROJECT: 'made-up',
    FLICKER_INCIDENTS: '',
  };
  const incident = (args, env = {}) =>
    spawnSync('bash', ['scripts/release/server.sh', 'incident', ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        ...settings,
        ...env,
      },
    });
  const made = () => {
    const [name] = readdirSync(join(home, 'Flicker/incidents'));
    const dir = join(home, 'Flicker/incidents', name);
    return { dir, files: readdirSync(dir).sort() };
  };

  const partOf = () => join(made().dir, 'logs.part');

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
    rmSync(join(dir, 'logs.txt.gz.age.sha256'));
    expect(incident(['read', join(dir, 'logs.txt.gz.age')]).stderr).toContain('is missing');
  });

  it.each([
    ['the connection breaks', () => gzipSync(logs()).subarray(0, -200), '255'],
    ['only the end is missing', () => gzipSync(logs('')), '0'],
    [
      'the server cannot read a log',
      () => gzipSync(logs('##### end, journalctl ended with 1\n')),
      '0',
    ],
    [
      'lines are missing in the middle',
      () => gzipSync(logs(undefined, [...all.slice(0, 2000), ...all.slice(3000)])),
      '0',
      '1000 lines are missing',
    ],
    ['ssh reports a failure', () => gzipSync(logs()), '1'],
  ])('keeps what came, and says so, when %s', (_, bytes, code, why = '') => {
    writeFileSync(answer, bytes());
    const { status, stderr } = incident([start], { SSH_CODE: code });
    expect(status).toBe(1);
    expect(stderr).toContain('The logs are NOT complete');
    const { dir, files } = made();
    const file = 'logs-not-complete.txt.gz.age';
    expect(files).toEqual([file, `${file}.sha256`, 'report.txt']);
    expect(readFileSync(join(dir, 'report.txt'), 'utf8')).toMatch(
      new RegExp(`The logs are NOT complete: .*${why}`),
    );
    expect(incident(['read', join(dir, file)]).stdout).toContain(marker);
  });

  it.each([
    ['the server goes quiet', { FLICKER_QUIET_SECONDS: '1' }, 'the server sent nothing'],
    ['the owner presses Ctrl-C', {}, 'it was stopped by hand'],
  ])(
    'keeps what came, with a draft, when %s',
    async (_, more, why) => {
      writeFileSync(answer, gzipSync(logs()).subarray(0, -200));
      const child = spawn('bash', ['scripts/release/server.sh', 'incident', start], {
        cwd: ROOT,
        env: { ...process.env, ...settings, HANG: '1', ...more },
      });
      let errors = '';
      child.stderr.on('data', (chunk) => (errors += chunk));
      const ended = new Promise((done) => child.once('close', done));
      if (Object.keys(more).length === 0) {
        // `server.sh` becomes the program itself, so the signal reaches it.
        await expect
          .poll(() => existsSync(join(temp, 'script')) && statSync(partOf()).size, {
            timeout: 9000,
          })
          .toBeGreaterThan(1000);
        child.kill('SIGINT');
      }
      expect(await ended).toBe(1);
      expect(errors).toContain(`The logs are NOT complete: ${why}`);
      const { dir, files } = made();
      const file = 'logs-not-complete.txt.gz.age';
      expect(files).toEqual([file, `${file}.sha256`, 'report.txt']);
      expect(readFileSync(join(dir, 'report.txt'), 'utf8')).toContain(why);
      expect(incident(['read', join(dir, file)]).stdout).toContain(marker);
    },
    20_000,
  );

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

  it.each([
    ['no', [], 'not in the vault'],
    [
      'a wrong',
      [{ name: 'flicker/backup-public-key', login: { password: 'age1wrong' } }],
      'is not a public key',
    ],
  ])('asks the server nothing with %s key in the vault', (_, items, why) => {
    writeFileSync(join(temp, 'other.json'), JSON.stringify(items));
    const { status, stderr } = incident([start], { VAULT: join(temp, 'other.json') });
    expect([status, stderr]).toEqual([1, expect.stringContaining(why)]);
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
