import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** Samples for developers. They must never reach a restaurant. */
const LEFT_OUT = ['docks/hello'];

// The esbuild that tsx brings, so the lockfile decides its version.
const fromApi = createRequire(join(ROOT, 'apps/api/package.json'));
const { build } = createRequire(fromApi.resolve('tsx/package.json'))('esbuild');

const ENTRY_POINTS = ['apps/api/src/server', 'packages/db/src/cli', 'infra/backup/src/cli'].filter(
  (name) => existsSync(join(ROOT, `${name}.ts`)),
);

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

/** Version of the current commit: its UTC time, then its id. */
export function commitVersion() {
  const time = new Date(Number(git('show', '-s', '--format=%ct', 'HEAD')) * 1000);
  const stamp = time.toISOString().replace(/[-:]|\.\d+/g, '');
  return `${stamp}-${git('rev-parse', '--short=12', 'HEAD').slice(0, 12)}`;
}

export function refuseUnsaved() {
  if (git('status', '--porcelain')) throw new Error('Commit or put away your changes first');
}

/**
 * Bundles the server, the database command and the backup into `out`. Files keep their place in the repo,
 * because the database command finds its migrations by its own place.
 */
export async function assemble(out) {
  rmSync(out, { recursive: true, force: true });
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: Object.fromEntries(ENTRY_POINTS.map((name) => [name, `${name}.ts`])),
    outdir: out,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    // Faster, but not in Node itself and never used here.
    external: ['pg-native'],
    // Some packages still use require().
    banner: {
      js: "import { createRequire as flickerRequire } from 'node:module'; const require = flickerRequire(import.meta.url);",
    },
    metafile: true,
    logLevel: 'error',
  });
  const wrong = Object.keys(result.metafile.inputs).filter(
    (f) => LEFT_OUT.some((dir) => f.startsWith(`${dir}/`)) || f.includes('/testing'),
  );
  if (wrong.length) throw new Error(`Test or sample code would be released: ${wrong.join(', ')}`);

  const folders = [
    'packages/db/migrations',
    ...globSync('docks/*/db/migrations', { cwd: ROOT }).filter(
      (dir) => !LEFT_OUT.some((left) => dir.startsWith(`${left}/`)),
    ),
    'infra/server',
  ];
  for (const dir of folders) {
    if (existsSync(join(ROOT, dir))) {
      cpSync(join(ROOT, dir), join(out, dir), {
        recursive: true,
        filter: (path) => !/\.test\.\w+$/.test(path),
      });
    }
  }
  writeFileSync(join(out, 'VERSION'), commitVersion());
}

/** Packs a folder into one file and returns its fingerprint. */
export function pack(folder, file) {
  mkdirSync(dirname(file), { recursive: true });
  execFileSync('tar', ['-czf', file, '-C', folder, '.'], {
    // Stops macOS from adding its own hidden files.
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  refuseUnsaved();
  const folder = join(ROOT, 'tmp/release/server');
  await assemble(folder);
  const file = join(ROOT, `tmp/release/flicker-${commitVersion()}.tar.gz`);
  const sha = pack(folder, file);
  writeFileSync(`${file}.sha256`, sha);
  console.log(`${file}\n${sha}`);
}
