import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

/** This repo is public, so a pushed secret is a leaked secret. */
const FORBIDDEN_FILES = [
  [/^\.env(\..+)?$/, 'environment file'],
  [/\.(pem|key|p12|pfx|jks)$/i, 'key file'],
  [/^\.flicker-session$/, 'vault session'],
  [/^(service-account|credentials).*\.json$/i, 'credentials file'],
];
const ALLOWED_FILES = new Set(['.env.example']);

const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{50,}\b/, 'GitHub token'],
  [/\bAIza[A-Za-z0-9_-]{35}/, 'Google API key'],
  [/\bGOCSPX-[A-Za-z0-9_-]{20,}/, 'Google client secret'],
  [/\bAKIA[A-Z0-9]{16}\b/, 'AWS key'],
  [/\bxkeysib-[a-f0-9]{32,}/, 'Brevo key'],
  [/\brzp_live_[A-Za-z0-9]{10,}/, 'Razorpay live key'],
  [/\bsk-[A-Za-z0-9_-]{24,}/, 'API secret key'],
  // A password inside a connection address, unless it is a local or placeholder one.
  [
    /\b[a-z][a-z0-9+]*:\/\/[^\s:/@'"`]+:(?!\$|<|%)[^\s@'"`]{4,}@(?!(?:localhost|127\.0\.0\.1|postgres|db)(?:[:/]|$))[a-z0-9.-]+/i,
    'password in an address',
  ],
  [
    /\b[A-Z0-9_]*(?:SECRET|PASSWORD|TOKEN|API_KEY|PRIVATE_KEY)[A-Z0-9_]*\s*[=:]\s*['"]?(?!\$|<|process\b)[A-Za-z0-9+/_-]{24,}/,
    'secret value',
  ],
];

/** Problem with a file's name, or null. */
export function checkName(path) {
  const name = basename(path);
  if (ALLOWED_FILES.has(name)) return null;
  return FORBIDDEN_FILES.find(([re]) => re.test(name))?.[1] ?? null;
}

/** Problems in a file's text. Never returns the text itself, so logs stay clean. */
export function checkText(text) {
  const found = [];
  text.split('\n').forEach((line, i) => {
    for (const [re, what] of PATTERNS) if (re.test(line)) found.push({ line: i + 1, what });
  });
  return found;
}

function main() {
  // Tracked files and new ones that are not ignored.
  const files = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const problems = [];
  for (const path of new Set(files.split('\0').filter(Boolean))) {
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
  if (problems.length) {
    console.error(`Possible secrets (values not shown):\n${problems.join('\n')}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
