import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The made-up restaurant for trying things out (apps/api/test-cafe), on the real server.
 *   test-cafe.mjs sign-in   makes the PINs and saves them in the vault. Reads the owner's address
 *                           from stdin: one that you can read and that has no restaurant yet
 *   test-cafe.mjs bundle    only builds it, into tmp/test-cafe/run.mjs
 *   test-cafe.mjs run       makes the restaurant, or adds what is new in this version
 * Run it from the version that the server runs. It stops if that is another one.
 * Needs FLICKER_PROJECT, and gcloud signed in to Flicker's own Google account.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ITEM = 'flicker/test-cafe';
const ROLES = ['owner', 'manager', 'cashier', 'waiter', 'kitchen'];

const vault = (what, input) =>
  execFileSync('sh', ['scripts/secret.sh', what, ITEM], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
    ...(input !== undefined ? { input } : {}),
  });

/** Four digits, all different from the others, and none that is easy to guess. */
function makePins() {
  const pins = new Set();
  while (pins.size < ROLES.length) {
    const pin = String(randomInt(10_000)).padStart(4, '0');
    if (
      new Set(pin).size === 4 &&
      !/012|123|234|345|456|567|678|789|987|876|765|654|543|432|321|210/.test(pin)
    ) {
      pins.add(pin);
    }
  }
  return Object.fromEntries([...pins].map((pin, n) => [ROLES[n], pin]));
}

/** One line each, so that a person can read it in the vault too. */
const write = (email, pins) =>
  [`owner email: ${email}`, ...ROLES.map((role) => `${role} PIN: ${pins[role]}`)].join('\n');
function read(text) {
  const line = (name) => new RegExp(`^${name}: (.+)$`, 'm').exec(text)?.[1]?.trim();
  const email = line('owner email');
  const pins = Object.fromEntries(ROLES.map((role) => [role, line(`${role} PIN`)]));
  if (!email || Object.values(pins).some((pin) => !pin)) {
    throw new Error(`${ITEM} in the vault is not as this made it`);
  }
  return { email, pins };
}

async function bundle() {
  // As pack.mjs does: the esbuild that tsx brings, so the lockfile decides its version.
  const fromApi = createRequire(join(ROOT, 'apps/api/package.json'));
  const { build } = createRequire(fromApi.resolve('tsx/package.json'))('esbuild');
  const file = join(ROOT, 'tmp/test-cafe/run.mjs');
  mkdirSync(dirname(file), { recursive: true });
  await build({
    absWorkingDir: ROOT,
    entryPoints: ['apps/api/test-cafe/run.ts'],
    outfile: file,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    external: ['pg-native'],
    banner: {
      js: "import { createRequire as flickerRequire } from 'node:module'; const require = flickerRequire(import.meta.url);",
    },
    logLevel: 'error',
  });
  return file;
}

function gcloud(what, args, input) {
  const project = process.env['FLICKER_PROJECT'];
  if (!project) throw new Error('Set FLICKER_PROJECT to the Google Cloud project id');
  const where = [
    '--project',
    project,
    '--zone',
    'asia-south1-a',
    '--tunnel-through-iap',
    '--quiet',
  ];
  execFileSync('gcloud', ['compute', what, ...where, ...args], {
    stdio: [input === undefined ? 'ignore' : 'pipe', 'inherit', 'inherit'],
    ...(input !== undefined ? { input } : {}),
  });
}

const url = (role, database) =>
  `postgresql://flicker_${role}@%2Frun%2Fpostgresql/flicker_${database}`;
/** As the API itself runs, with the same settings and rights, and no more. */
const ON_SERVER = `
set -eu
at=/run/flicker-test-cafe.mjs
trap 'sudo rm -f $at ~/flicker-test-cafe.mjs' EXIT
sudo install -m 644 ~/flicker-test-cafe.mjs $at
sudo systemd-run --quiet --pipe --wait --collect --unit flicker-test-cafe \\
  -p User=flicker -p Group=flicker -p EnvironmentFile=/etc/flicker/api.env \\
  -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes \\
  -p MemoryMax=400M -p RuntimeMaxSec=300 -p WorkingDirectory=/opt/flicker/current \\
  -E NODE_ENV=production -E NODE_OPTIONS=--max-old-space-size=256 \\
  -E FLICKER_CONTROL_URL=${url('app', 'control')} -E FLICKER_DATA_URL=${url('app', 'data')} \\
  -E FLICKER_AUTH_URL=${url('auth', 'control')} -E FLICKER_ADMIN_URL=${url('admin', 'control')} \\
  /opt/flicker/node/bin/node $at
`;

const what = process.argv[2];
if (what === 'sign-in') {
  let email = '';
  for await (const part of process.stdin) email += part;
  email = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Give the address on stdin');
  process.stdout.write(vault('put', write(email, makePins())));
} else if (what === 'bundle') {
  console.log(await bundle());
} else if (what === 'run') {
  const signIn = read(vault('get'));
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  const file = await bundle();
  gcloud('scp', [file, 'flicker:~/flicker-test-cafe.mjs']);
  // The sign-in goes through the pipe, so that no list of commands shows it.
  gcloud(
    'ssh',
    ['flicker', '--command', ON_SERVER],
    JSON.stringify({ ...signIn, commit: commit.trim().slice(0, 12) }),
  );
} else {
  console.error('Usage: test-cafe.mjs sign-in | bundle | run');
  process.exitCode = 2;
}
