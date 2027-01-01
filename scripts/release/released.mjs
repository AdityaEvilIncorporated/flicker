import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * What must hold before a version goes live without somebody typing "go live".
 *   node scripts/release/released.mjs v1.2.0    is this folder exactly that tag, and is it on main?
 * Changes nothing, and needs nothing installed. Used by server.sh, edge.mjs and .github/workflows/deploy-production.yml.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function gitIn(cwd) {
  return (...args) => {
    const { status, stdout } = spawnSync('git', args, { cwd, encoding: 'utf8' });
    return status === 0 ? stdout.trim() : undefined;
  };
}

/** Why this folder is not a released version, or undefined. */
export function releaseProblem(tag, cwd = ROOT) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag ?? '')) return 'The tag must look like v1.2.3';
  const git = gitIn(cwd);
  const commit = git('rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`);
  if (commit === undefined) return `The tag ${tag} is not here. Run: git fetch --tags`;
  if (git('merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main') === undefined) {
    return `${tag} is not on main`;
  }
  if (git('rev-parse', 'HEAD') !== commit) return `This folder is not at ${tag}`;
  if (git('status', '--porcelain') !== '') return 'This folder has changes that are not committed';
  return undefined;
}

/** Why the sites must wait, or undefined. The server goes first (docs/LAUNCH.md). */
export async function serverProblem(appUrl, version, get = fetch) {
  let reply;
  try {
    reply = await get(new URL('/api/version', appUrl), {
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return 'The server does not answer';
  }
  if (reply.status === 404) return 'The server runs an older version. Install this one there first';
  if (reply.status !== 200) return `The server does not say its version (${reply.status})`;
  const body = await reply.json().catch(() => undefined);
  if (body?.version !== version)
    return 'The server runs another version. Install this one there first';
  return undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const problem = releaseProblem(process.argv[2]);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  console.log(`${process.argv[2]} is on main`);
}
