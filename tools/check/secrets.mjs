import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * This repo is public, so a pushed secret is a leaked secret. This catches common mistakes, not every
 * secret. For a false alarm, add `secret-check: allow` to the line; reviewers then see it.
 */
const FORBIDDEN_FILES = [
  [/^\.env(rc|\..+)?$|\.env$|^\.dev\.vars/, 'environment file'],
  [/\.(pem|key|p12|pfx|jks|keystore|kdbx|age)$|^id_(rsa|dsa|ecdsa|ed25519)$/i, 'key file'],
  [/^\.(flicker-session|netrc|pgpass)$/, 'sign-in file'],
  [/^(service-account|credentials|client_secret).*\.json$/i, 'credentials file'],
];
const ALLOWED_FILES = new Set(['.env.example']);
const ALLOW_LINE = 'secret-check: allow';

const FORMATS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAGE-SECRET-KEY-1/, 'private key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{50,}/, 'GitHub token'],
  [/\bAIza[A-Za-z0-9_-]{35}|\bGOCSPX-[A-Za-z0-9_-]{20,}/, 'Google key'],
  [/\bA[KS]IA[A-Z0-9]{16}\b/, 'AWS key'],
  [/\bx(keysib|smtpsib)-[a-f0-9]{32,}/, 'Brevo key'],
  [/\brzp_live_[A-Za-z0-9]{10,}|\bsk_live_[A-Za-z0-9]{10,}/, 'payment key'],
  [
    /\bsk-(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}|\bnpm_[A-Za-z0-9]{36}|\bxox[abprs]-[A-Za-z0-9-]{10,}/,
    'API key',
  ],
  [
    /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}|--token[ =]eyJ[A-Za-z0-9_-]{20,}/,
    'signed token',
  ],
];

const NAME = '(?:secret|passw(?:or)?d|token|api_?key|private_?key)';
/** name = 'value', "name": "value", name: string = 'value', env.NAME ?? 'value' */
const QUOTED = new RegExp(
  `${NAME}\\w*['"]?\\]?\\s*(?::\\s*string\\s*)?(?:=|:|\\?\\?|\\|\\|)\\s*(['"])([^\\s'"\`]{12,})\\1`,
  'gi',
);
/** NAME=value or NAME: value, as in env and YAML files */
const PLAIN = new RegExp(
  `^\\s*(?:export\\s+|-\\s+)?\\w*${NAME}\\w*\\s*[=:]\\s*([^\\s'"\`#]{8,})`,
  'i',
);
/** user:password@host */
const ADDRESS = /\b[a-z][a-z0-9+]*:\/\/[^\s:/@'"`]*:([^\s@/'"`]{4,})@([a-z0-9.-]+|\[::1\])/gi;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|postgres|db|(.+\.)?example\.(com|org))$/i;
const PLACEHOLDER = /replace|change-?me|example|placeholder|your[-_]/i;

/** Real secrets mix letters and digits. Code, paths and placeholders are left alone. */
const looksReal = (v) =>
  /[a-z]/i.test(v) && /\d/.test(v) && !PLACEHOLDER.test(v) && !/^[$<{/]|\$\{|[()]/.test(v);

function problemsIn(line) {
  if (line.includes(ALLOW_LINE)) return [];
  const found = FORMATS.filter(([re]) => re.test(line)).map(([, what]) => what);
  const plain = PLAIN.exec(line)?.[1];
  if ([...line.matchAll(QUOTED)].some((m) => looksReal(m[2])) || (plain && looksReal(plain)))
    found.push('secret value');
  if ([...line.matchAll(ADDRESS)].some((m) => !/^[$<{%]/.test(m[1]) && !LOCAL_HOST.test(m[2])))
    found.push('password in an address');
  return found;
}

/** Problem with a file's name, or null. */
export function checkName(path) {
  const name = basename(path);
  if (ALLOWED_FILES.has(name)) return null;
  return FORBIDDEN_FILES.find(([re]) => re.test(name))?.[1] ?? null;
}

/** Problems in a text. Never returns the text itself, so logs stay clean. */
export function checkText(text) {
  return text.split('\n').flatMap((l, i) => problemsIn(l).map((what) => ({ line: i + 1, what })));
}

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

/** Tracked files, and new ones that are not ignored. */
function checkFiles() {
  const problems = [];
  const files = git('ls-files', '-z', '-co', '--exclude-standard').split('\0').filter(Boolean);
  for (const path of new Set(files)) {
    const bad = checkName(path);
    if (bad) problems.push(`${path}: ${bad}`);
    let data;
    try {
      data = readFileSync(path);
    } catch (e) {
      // Deleted but not committed yet, or a folder link. Anything else is a real failure.
      if (e.code === 'ENOENT' || e.code === 'EISDIR') continue;
      throw e;
    }
    if (data.includes(0)) continue;
    for (const p of checkText(data.toString('utf8'))) problems.push(`${path}:${p.line}: ${p.what}`);
  }
  return problems;
}

/** Every line added by each commit in a range: a secret removed later is still in the history. */
export function checkHistory(log) {
  const problems = [];
  let commit = '';
  let path = '';
  let inHeader = false;
  for (const line of log.split('\n')) {
    if (line.startsWith('commit ')) commit = line.slice(7, 17);
    else if (line.startsWith('diff --git ')) inHeader = true;
    else if (line.startsWith('@@')) inHeader = false;
    else if (inHeader && line.startsWith('+++ b/')) {
      path = line.slice(6);
      const bad = checkName(path);
      if (bad) problems.push(`${commit} ${path}: ${bad}`);
    } else if (!inHeader && line.startsWith('+')) {
      for (const what of problemsIn(line.slice(1))) problems.push(`${commit} ${path}: ${what}`);
    }
  }
  return problems;
}

function main() {
  const [flag, range] = process.argv.slice(2);
  if (flag && (flag !== '--range' || !range)) throw new Error('Usage: secrets.mjs [--range A..B]');
  const problems = range
    ? checkHistory(
        git(
          'log',
          '-p',
          '-m',
          '--no-color',
          '--no-ext-diff',
          '--src-prefix=a/',
          '--dst-prefix=b/',
          '--format=commit %H',
          range,
        ),
      )
    : checkFiles();
  if (problems.length) {
    console.error(`Possible secrets (values not shown):\n${problems.join('\n')}`);
    if (range)
      console.error('If one is real, replace that secret now. Removing the line is not enough.');
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
