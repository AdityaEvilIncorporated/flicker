import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DOCK_ID_RE = /^[a-z][a-z0-9-]{0,62}$/;

const dockId = process.argv[2];
if (!dockId || !DOCK_ID_RE.test(dockId)) {
  console.error('Usage: node tools/dock-matrix-test/run.mjs <dock-id>');
  process.exit(1);
}

const testsDir = join(REPO_ROOT, 'docks', dockId, 'tests');
if (!existsSync(testsDir)) {
  console.error(`Dock tests directory not found: docks/${dockId}/tests`);
  process.exit(1);
}

const result = spawnSync('pnpm', ['exec', 'vitest', 'run', `docks/${dockId}/tests`], {
  cwd: REPO_ROOT,
  env: { ...process.env, CI: '1', NO_COLOR: '1' },
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
