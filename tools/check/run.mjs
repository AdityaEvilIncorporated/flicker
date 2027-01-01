import { spawn } from 'node:child_process';

/**
 * Runs every check and prints output only for the ones that fail. The tests come last and alone: beside
 * the others they get so little of the machine that some run out of time (F-027).
 */
const STEPS = [
  ['secrets', ['secrets']],
  ['format', ['format:check']],
  ['types', ['typecheck']],
  ['type coverage', ['typecheck:coverage']],
  ['lint', ['lint']],
  ['docks', ['docks:lint']],
  ['build', ['build']],
];
const TESTS = ['tests', ['test', '--reporter=agent']];

function run([name, args]) {
  return new Promise((resolve) => {
    const child = spawn('pnpm', ['--silent', ...args], {
      env: { ...process.env, CI: '1', NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', (e) => resolve({ name, ok: false, out: String(e) }));
    child.on('close', (code) =>
      resolve({
        name,
        ok: code === 0,
        out: out.trim() || `pnpm ${args.join(' ')} exited with ${code}`,
      }),
    );
  });
}

const results = [...(await Promise.all(STEPS.map(run))), await run(TESTS)];
const failed = results.filter((r) => !r.ok);
for (const r of failed) console.error(`\n--- ${r.name} failed ---\n${r.out}`);
if (failed.length) process.exit(1);
console.log(`All checks passed: ${results.map((r) => r.name).join(', ')}`);
