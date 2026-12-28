import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** Fails when a TypeScript file is in no package's type check, so a new package cannot be forgotten. */
const covered = new Set();
for (const manifest of globSync('{apps,packages,docks,tools,infra}/*/package.json')) {
  const dir = dirname(manifest);
  const script = JSON.parse(readFileSync(manifest, 'utf8')).scripts?.typecheck;
  // "tsc", or "tsc && tsc -p other.json" for files that need other settings.
  for (const step of script?.split(' && ') ?? []) {
    const config = /^tsc(?: -p (\S+))?$/.exec(step);
    if (!config) continue;
    const list = execFileSync(
      'node_modules/.bin/tsc',
      ['-p', `${dir}/${config[1] ?? 'tsconfig.json'}`, '--listFilesOnly'],
      { encoding: 'utf8' },
    );
    for (const f of list.split('\n')) covered.add(resolve(f));
  }
}

const files = execFileSync(
  'git',
  ['ls-files', '-z', '-co', '--exclude-standard', '*.ts', '*.tsx', '*.mts'],
  {
    encoding: 'utf8',
  },
);
const missed = files
  .split('\0')
  .filter(
    (f) =>
      f &&
      existsSync(f) &&
      !f.startsWith('tools/manifest-lint/__fixtures__/') &&
      !covered.has(resolve(f)),
  );
if (missed.length) {
  console.error(
    `Not type checked. The package needs "typecheck": "tsc" and a tsconfig.json that includes:\n${missed.join('\n')}`,
  );
  process.exit(1);
}
