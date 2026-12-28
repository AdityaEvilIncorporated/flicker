import { spawn } from 'node:child_process';
import { globSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** Runs ESLint once per typed package so each Node process holds only that package's tsconfigs. */
const CONCURRENCY = 2;
const root = process.cwd();
const eslintBin = resolve(root, 'node_modules/.bin/eslint');

const typedDirs = [
  ...new Set(
    globSync('{apps,docks,packages}/*/tsconfig*.json', { cwd: root })
      .map((file) => dirname(file))
      .filter((dir) => dir !== 'packages/config'),
  ),
].sort();

const jobs = [
  ...typedDirs.map((dir) => ({ label: dir, args: ['--max-warnings', '0', dir] })),
  {
    label: 'root',
    args: [
      '--max-warnings',
      '0',
      ...typedDirs.flatMap((dir) => ['--ignore-pattern', `${dir}/**`]),
      '.',
    ],
  },
];

function run({ label, args }) {
  return new Promise((resolveJob) => {
    const child = spawn(eslintBin, args, {
      env: { ...process.env, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', (e) => resolveJob({ label, ok: false, out: String(e) }));
    child.on('close', (code) =>
      resolveJob({
        label,
        ok: code === 0,
        out: out.trim() || `eslint exited with ${code}`,
      }),
    );
  });
}

const results = [];
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++];
    results.push(await run(job));
  }
}

await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
const failed = results.filter((r) => !r.ok);
for (const r of failed) console.error(`\n--- lint failed: ${r.label} ---\n${r.out}`);
if (failed.length) process.exit(1);
