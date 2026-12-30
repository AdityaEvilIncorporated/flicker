/**
 * After a security incident: saves the server's logs, encrypted, and writes a draft of the report to
 * CERT-In. It sends nothing to anybody and changes nothing on the server. See docs/INCIDENT.md.
 */
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, realpathSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { constants, createGunzip } from 'node:zlib';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const COLLECT = fileURLToPath(new URL('./incident-collect.sh', import.meta.url));
const ZONE = 'asia-south1-a';
const FILL = (what) => `[FILL IN: ${what}]`;
const LOGS = 'logs.txt.gz.age';
const CUT_OFF = 'logs-not-complete.txt.gz.age';

const run = promisify(execFile);
/** The same library as the backups, at the version in the lockfile. */
async function age() {
  const fromBackup = createRequire(join(ROOT, 'infra/backup/package.json'));
  let found;
  try {
    found = fromBackup.resolve('age-encryption');
  } catch {
    throw new Error('Run this first: pnpm install --frozen-lockfile');
  }
  return import(pathToFileURL(found).href);
}

/** India's time, which the form asks for, as dd/mm/yyyy hh:mm. */
export function india(ms) {
  const shifted = new Date(ms + 330 * 60_000).toISOString();
  return `${shifted.slice(8, 10)}/${shifted.slice(5, 7)}/${shifted.slice(0, 4)} ${shifted.slice(11, 16)}`;
}

/** `2026-12-30 01:00` or `2026-12-30 01:00 2026-12-30 05:00`, India time. Without an end: until now. */
export function period(words, now = Date.now()) {
  const found = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?: (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}))?$/.exec(
    words.join(' '),
  );
  if (!found) {
    throw new Error(
      'Usage: server.sh incident FROM [TO], in India time, such as: server.sh incident 2026-12-30 01:00',
    );
  }
  const time = (day, clock) => {
    const ms = Date.parse(`${day}T${clock}:00+05:30`);
    const [year, month, date] = day.split('-');
    // 31 February would quietly become 3 March.
    if (Number.isNaN(ms) || india(ms) !== `${date}/${month}/${year} ${clock}`) {
      throw new Error(`There is no ${day} ${clock}`);
    }
    return ms;
  };
  const from = time(found[1], found[2]);
  const to = found[3] ? time(found[3], found[4]) : now;
  if (from >= now) throw new Error('That time has not come yet. Give India time');
  if (to <= from) throw new Error('The end must be after the start');
  return { from, to: Math.min(to, now) };
}

/** The folder for incidents. Never inside a git folder: the repo is public. */
export async function incidentsFolder(path) {
  const wanted = resolve(path);
  let there = wanted;
  while (!existsSync(there)) there = dirname(there);
  for (let dir = realpathSync(there); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) {
      throw new Error(`${wanted} is inside a git folder. Logs and reports must stay out of git`);
    }
    if (dir === dirname(dir)) break;
  }
  await mkdir(wanted, { recursive: true, mode: 0o700 });
  return wanted;
}

/** What the server said, for a person to read. The server may be in the wrong hands. */
export const plain = (text) =>
  String(text ?? '')
    .replace(/[^\x20-\x7e]/g, '?')
    .slice(0, 200)
    .trim();

/** The facts at the start of what was saved. */
export function parseFacts(text) {
  const start = text.indexOf('##### facts\n');
  const end = text.indexOf('##### end of facts\n');
  if (start !== 0 || end < 0) return {};
  return Object.fromEntries(
    text
      .slice(start, end)
      .split('\n')
      .slice(1, -1)
      .map((line) => [line.split('=')[0], plain(line.slice(line.indexOf('=') + 1))]),
  );
}

/** Made before the server is asked, so that a missing library or a wrong key costs no logs. */
export async function encrypterFor(recipient) {
  const encrypter = new (await age()).Encrypter();
  try {
    encrypter.addRecipient(recipient);
  } catch {
    throw new Error('flicker/backup-public-key in the vault is not a public key');
  }
  return encrypter;
}

/**
 * Counts the log lines. journald numbers its entries without a gap, and journalctl says nothing about
 * a file that was deleted or overwritten. So a number that is not there is a line that was lost.
 */
export function lineCounter() {
  const runs = new Map();
  let rest = '';
  let entries = 0;
  let unnumbered = 0;
  let first = Infinity;
  let last = -Infinity;
  const read = (line) => {
    if (line[0] !== '{') return;
    entries += 1;
    // Quotes inside a value are escaped, and no program can write a field that starts with __.
    const number = Number(/"__SEQNUM":"(\d+)"/.exec(line)?.[1] ?? NaN);
    const id = /"__SEQNUM_ID":"(\w+)"/.exec(line)?.[1];
    const at = Number(/"__REALTIME_TIMESTAMP":"(\d+)"/.exec(line)?.[1] ?? NaN) / 1000;
    if (at < first) first = at;
    if (at > last) last = at;
    if (Number.isNaN(number) || id === undefined) {
      unnumbered += 1;
      return;
    }
    const run = runs.get(id) ?? { low: number, high: number, count: 0 };
    run.low = Math.min(run.low, number);
    run.high = Math.max(run.high, number);
    run.count += 1;
    runs.set(id, run);
  };
  return {
    add(text) {
      const lines = (rest + text).split('\n');
      rest = lines.pop();
      for (const line of lines) read(line);
    },
    result() {
      const missing = [...runs.values()].reduce(
        (sum, { low, high, count }) => sum + Math.max(0, high - low + 1 - count),
        0,
      );
      return { entries, unnumbered, missing, first, last };
    },
  };
}

/**
 * Encrypts what comes in, already compressed, into `file`. Unpacks it on the side, only in memory, to
 * read the facts and to see whether it goes to its end. Nothing unencrypted reaches the disk.
 */
export async function save(source, encrypter, file) {
  const counter = lineCounter();
  const inside = createHash('sha256');
  const outside = createHash('sha256');
  let head = '';
  let tail = Buffer.alloc(0);
  let packed = 0;
  let problem = '';

  const gunzip = createGunzip();
  gunzip.on('data', (chunk) => {
    const text = chunk.toString('latin1');
    if (head.length < 65_536) head += text;
    counter.add(text);
    tail = Buffer.concat([tail, chunk.subarray(-100)]).subarray(-100);
  });
  const unpacked = new Promise((done) => {
    gunzip.once('end', done);
    gunzip.once('error', () => {
      problem ||= 'the connection ended too early, or the file is damaged';
      done();
    });
  });
  async function* read() {
    // What came before a break is worth keeping, so a break ends this instead of failing it.
    try {
      for await (const chunk of source) {
        inside.update(chunk);
        packed += chunk.length;
        if (!gunzip.destroyed && !gunzip.write(chunk)) {
          await new Promise((next) => {
            const go = () => {
              gunzip.off('drain', go).off('close', go);
              next();
            };
            gunzip.once('drain', go).once('close', go);
          });
        }
        yield new Uint8Array(chunk);
      }
    } catch (e) {
      problem ||= `the connection broke: ${plain(e.message)}`;
    }
    if (!gunzip.destroyed) gunzip.end();
  }
  const encrypted = await encrypter.encrypt(Readable.toWeb(Readable.from(read())));
  await pipeline(
    Readable.fromWeb(encrypted),
    new Transform({
      transform(chunk, _, next) {
        outside.update(chunk);
        next(null, chunk);
      },
    }),
    createWriteStream(file, { flags: 'wx', mode: 0o600, flush: true }),
  );
  await unpacked;
  const end = /\n##### end, journalctl ended with (\d+)\n$/.exec(tail.toString('latin1'));
  if (!end) problem ||= 'the end is missing';
  else if (end[1] !== '0') problem ||= 'the server could not read all of its logs';
  const lines = counter.result();
  // Also when something else went wrong: how much is lost is worth knowing.
  if (lines.missing > 0) {
    const gap = `${lines.missing} lines are missing between the first and the last one`;
    problem = problem ? `${problem}, and ${gap}` : gap;
  } else if (lines.unnumbered > 0) {
    problem ||= 'some lines have no number, so a gap would not show';
  }
  return {
    facts: parseFacts(head),
    lines,
    problem,
    packed,
    inside: inside.digest('hex'),
    outside: outside.digest('hex'),
  };
}

/** The kinds of incident in Annexure I of CERT-In's directions of 28 April 2022, in short. */
const KINDS = [
  'Targeted scanning or probing of critical networks or systems',
  'Compromise of critical systems or information',
  'Unauthorised access to IT systems or data',
  'Website defaced or broken into',
  'Malicious code: virus, ransomware, spyware, cryptominer and the like',
  'Attack on a server (database, mail, DNS) or a network device',
  'Identity theft, spoofing or phishing',
  'Denial of service (DoS, DDoS)',
  'Attack on an application, such as e-commerce',
  'Data breach',
  'Data leak',
  'Attack or incident affecting digital payments',
  'Malicious or fake mobile app',
  'Unauthorised access to a social media account',
  'Attack or suspicious activity affecting cloud systems',
];

const seconds = (value) => (/^\d{9,11}(\.\d+)?$/.test(value ?? '') ? Number(value) * 1000 : NaN);
const clock = (value) => (Number.isNaN(seconds(value)) ? '' : `${india(seconds(value))} IST`);

function checked({ missing, unnumbered }) {
  if (unnumbered > 0) return 'not all lines are numbered, so missing ones may not show.';
  return `the lines are numbered, and ${missing || 'none'} ${missing > 1 ? 'are' : 'is'} missing between the first and the last one.`;
}

export function report({ from, to, savedAt, facts, saved, machine, address, contact, file }) {
  const known = (value, what) => plain(value) || FILL(what);
  const version = facts.release_started || facts.release;
  const notes = [];
  if (file && saved.problem) notes.push(`The logs are NOT complete: ${saved.problem}.`);
  if (file && saved.lines.entries === 0) notes.push('The server has no log lines from this time.');
  if (seconds(facts.logs_since) > from + 60_000) {
    notes.push(`The server's logs only begin at ${clock(facts.logs_since)}.`);
  }
  if (Number(facts.gaps) > 0) {
    notes.push(`During a flood the server dropped log lines. It noted this ${facts.gaps} times.`);
  }
  if (file && !facts.gaps) {
    notes.push('Whether the server dropped log lines during a flood could not be read.');
  }
  if (facts.release && facts.release_started && facts.release !== facts.release_started) {
    notes.push(`The program runs ${facts.release_started}, but ${facts.release} is installed.`);
  }
  if (Math.abs(seconds(facts.clock) - savedAt) > 10 * 60_000) {
    notes.push(`The server's clock said ${clock(facts.clock)} when the logs were saved.`);
  }
  const services = Object.entries(facts)
    .filter(([name]) => name.startsWith('service '))
    .map(([name, state]) => `${plain(name.slice(8))} ${state || 'unknown'}`);
  const parts = [
    ['Program', version && `Flicker ${version}`],
    ['Runs on', facts.node && facts.node.replace(/^node-/, 'Node ')],
    ['Database', facts.postgres && `PostgreSQL ${facts.postgres}`],
    ['Tunnel', facts.cloudflared && `cloudflared ${facts.cloudflared}`],
    ['Kernel', facts.kernel],
    ['Running since', facts.up_since && `${facts.up_since} UTC`],
    ['When saved', services.join(', ')],
  ].filter(([, value]) => value);

  return `DRAFT. NOT SENT. Made by a program on ${india(savedAt)} IST.
Replace every ${FILL('...')}, tick what fits, and delete these lines.
Send it within 6 hours of noticing the incident, even if something is still unknown.
To: incident@cert-in.org.in    Phone: 1800-11-4949
Form, if you prefer it: https://www.cert-in.org.in/PDF/certinirform.pdf
------------------------------------------------------------------------

Subject: Cyber security incident report

1. WHO REPORTS

We report an incident that affects our own system.
${contact || ['your name and role', 'organisation', 'phone', 'email', 'postal address'].map(FILL).join('\n')}

2. THE INCIDENT

Occurred:  ${FILL('dd/mm/yyyy hh:mm, or "not known yet"')}
Noticed:   ${FILL('dd/mm/yyyy hh:mm')}
How it was noticed: ${FILL('for example an alarm, a message, a restaurant')}

Kind of incident (tick all that fit):
${KINDS.map((kind) => `[ ] ${kind}`).join('\n')}
[ ] Other: ${FILL('or delete')}

What happened, in short:
${FILL('what you saw, in your own words. Say what is only a guess')}

Personal data affected: ${FILL('yes, no or not known yet; whose, what kind and about how many')}

3. THE AFFECTED SYSTEM

What it is:       ordering and management software that restaurants use in the browser
Critical to us:   ${FILL('yes or no, and why')}
Address:          ${known(address, 'the web address')}
Public IP:        ${known(machine.ip, 'the IP address of the server')}
Server:           ${known(facts.host, 'the name of the server')}, a virtual machine at Google Cloud${machine.type ? `, ${plain(machine.type)}` : ''}${machine.state ? `, ${plain(machine.state)}` : ''}
Location:         Mumbai, Maharashtra, India (${ZONE})
Network:          Google Cloud. Visitors reach it through Cloudflare
Operating system: ${known(facts.os, 'the operating system')}
${parts.map(([name, value]) => `${`${name}:`.padEnd(18)}${value}`).join('\n')}

4. WHAT WAS DONE

${FILL('for example: server stopped, keys replaced, restaurants told. With times')}

5. LOGS

${
  file
    ? `Time asked for:  ${india(from)} to ${india(to)} IST
Lines found:     ${saved.lines.entries ? `${saved.lines.entries}, from ${india(saved.lines.first)} to ${india(saved.lines.last)} IST` : 'none'}
Saved at:        ${india(savedAt)} IST
What:            the system logs the server had of that time, the sign-ins to it, and its versions
Checked:         ${checked(saved.lines)}
                 This cannot show lines missing before the first or after the last one
Never kept:      the tunnel program's lines with the address of a failed request
File:            ${file}, encrypted, ${saved.packed} bytes before encryption
SHA-256:         ${saved.outside}
SHA-256 inside:  ${saved.inside} (once decrypted, before unpacking)
We keep these logs and will hand them over. Please tell us the safest way to send them.`
    : `The logs could not be saved: ${plain(saved?.problem) || 'the server did not answer'}.
${FILL('why, and what is being done to get them')}`
}
${notes.map((note) => `Note: ${note}`).join('\n')}
`;
}

async function vault(name) {
  const { stdout } = await run('sh', ['scripts/secret.sh', 'get', name], { cwd: ROOT });
  return stdout.trim();
}

async function describeMachine(project) {
  const fields = 'status,machineType.basename(),networkInterfaces[0].accessConfigs[0].natIP';
  try {
    const { stdout } = await run(
      'gcloud',
      ['compute', 'instances', 'describe', 'flicker', '--project', project, '--zone', ZONE].concat(
        `--format=csv[no-heading](${fields})`,
      ),
      { timeout: 60_000 },
    );
    const [state, type, ip] = stdout.trim().split(',');
    return { state, type, ip };
  } catch {
    return {};
  }
}

/** Ends a program and all it started: gcloud leaves its ssh behind. */
function endTree(pid) {
  if (!pid) return;
  const all = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? '';
  const pairs = all.split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const tree = [pid];
  for (const parent of tree) tree.push(...pairs.filter(([, p]) => p === parent).map(([p]) => p));
  for (const one of tree) {
    try {
      process.kill(one);
    } catch {
      // Ended by itself.
    }
  }
}

async function collect(words) {
  const { from, to } = period(words);
  const project = process.env.FLICKER_PROJECT;
  if (!project) throw new Error('Set FLICKER_PROJECT to the Google Cloud project id');
  const folder = await incidentsFolder(
    process.env.FLICKER_INCIDENTS || join(homedir(), 'Flicker/incidents'),
  );
  // From the vault and not from the server, which may be in the wrong hands.
  const recipient = await vault('flicker/backup-public-key').catch((e) => {
    throw new Error(`The key for the logs is missing. ${plain(e.stderr)}`);
  });
  const encrypter = await encrypterFor(recipient);
  const address = await vault('flicker/web-address').catch(() => '');
  // Optional: who reports, as lines of text. Saves typing on a bad day.
  const contact = (await vault('flicker/incident-contact').catch(() => ''))
    .split('\n')
    .map((line) => line.replace(/\p{Cc}/gu, ' ').trim())
    .join('\n');

  const savedAt = Date.now();
  const dir = join(folder, new Date(savedAt).toISOString().replace(/\.\d+/, '').replace(/:/g, '-'));
  await mkdir(dir, { mode: 0o700 });
  console.log(
    `Saving the logs from ${india(from)} to ${india(to)} IST. This can take some minutes`,
  );

  const machine = describeMachine(project);
  const script = await open(COLLECT);
  const child = spawn(
    'gcloud',
    [
      ...['compute', 'ssh', 'flicker', '--project', project, '--zone', ZONE],
      ...['--tunnel-through-iap', '--quiet', '--command'],
      `sudo bash -s ${Math.floor(from / 1000)} ${Math.ceil(to / 1000)}`,
    ],
    { stdio: [script.fd, 'pipe', 'inherit'] },
  );
  const ended = new Promise((done) => {
    child.once('error', () => done(-1));
    child.once('close', done);
  });
  // A server under attack may go quiet without closing the connection. The six hours run on, so that
  // ends like a broken one, and so does Ctrl-C: with a draft, and with what came until then.
  let stopped = '';
  const stop = (why) => {
    stopped ||= why;
    child.stdout.destroy();
    endTree(child.pid);
  };
  const quiet = Number(process.env.FLICKER_QUIET_SECONDS || 300);
  let timer;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop(`the server sent nothing for ${quiet} seconds`), quiet * 1000);
  };
  wait();
  child.stdout.on('data', wait);
  // Paused until it is read: listening alone would let the first lines go by.
  child.stdout.pause();
  // Only once: a second Ctrl-C ends it at once.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => stop('it was stopped by hand'));
  }
  const part = join(dir, 'logs.part');
  let saved;
  let file = '';
  try {
    saved = await save(child.stdout, encrypter, part);
    clearTimeout(timer);
    if ((await ended) !== 0) saved.problem ||= 'the connection to the server failed';
    if (stopped) saved.problem = stopped;
    if (saved.packed > 0) {
      file = saved.problem ? CUT_OFF : LOGS;
      await rename(part, join(dir, file));
      // `shasum -c` reads this.
      await writeFile(join(dir, `${file}.sha256`), `${saved.outside}  ${file}\n`, {
        flag: 'wx',
        mode: 0o600,
      });
    } else {
      saved.problem = stopped || 'the server did not send anything';
      await rm(part);
    }
  } catch (e) {
    // The six hours run on, so there is a draft even without logs.
    endTree(child.pid);
    await rm(part, { force: true });
    saved = { problem: `they could not be written: ${plain(e.message)}`, facts: {}, packed: 0 };
  } finally {
    clearTimeout(timer);
    await script.close();
  }
  await writeFile(
    join(dir, 'report.txt'),
    report({
      ...{ from, to, savedAt, saved, address, contact, file },
      machine: await machine,
      facts: saved.facts,
    }),
    { flag: 'wx', mode: 0o600 },
  );
  console.log(`Draft of the report: ${join(dir, 'report.txt')}`);
  if (file) console.log(`Logs, encrypted:     ${join(dir, file)}`);
  console.log('Nothing was sent. Send the report within 6 hours of noticing. See docs/INCIDENT.md');
  if (saved.problem) {
    console.error(`The logs are NOT ${file ? 'complete' : 'saved'}: ${saved.problem}. Try again`);
    process.exitCode = 1;
  } else if (saved.lines.entries === 0) {
    console.error(
      'But the server has no log lines from this time. Is it the right time, in India?',
    );
    process.exitCode = 1;
  }
}

/** Unpacks saved logs to the output, for `less` or a file outside the repo. */
async function show(path) {
  if (!path) throw new Error('Usage: server.sh incident read FILE');
  if (process.stdout.isTTY) throw new Error('Add  | less  or  > a file outside the repo');
  await stat(path);
  const sum = await readFile(`${path}.sha256`, 'utf8').catch(() => {
    throw new Error(`${basename(path)}.sha256 is missing. It belongs beside the logs`);
  });
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (sum.split(' ')[0] !== hash.digest('hex')) {
    throw new Error(`${basename(path)} does not match its checksum`);
  }
  const { Decrypter } = await age();
  const decrypter = new Decrypter();
  decrypter.addIdentity(await vault('flicker/backup-private-key'));
  const packed = await decrypter.decrypt(Readable.toWeb(createReadStream(path)));
  await pipeline(
    Readable.fromWeb(packed),
    // Logs that were cut off still show up to where they end.
    createGunzip({ finishFlush: constants.Z_SYNC_FLUSH }),
    process.stdout,
  ).catch((e) => {
    // `less` was closed before the end.
    if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw e;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077);
  const [first, ...rest] = process.argv.slice(2);
  try {
    if (first === 'read') await show(rest[0] && resolve(process.env.FLICKER_FROM ?? '.', rest[0]));
    else await collect(first ? [first, ...rest] : []);
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'Failed');
    process.exitCode = 1;
  }
}
