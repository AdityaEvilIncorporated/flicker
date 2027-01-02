import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { commitVersion, refuseUnsaved } from './pack.mjs';
import { releaseProblem, serverProblem } from './released.mjs';

/**
 * Builds the four sites and the Worker, and puts them on Cloudflare.
 *   node scripts/release/edge.mjs build        makes the folders only, in tmp/release/edge
 *   node scripts/release/edge.mjs preview      made-up data, on the test addresses
 *   node scripts/release/edge.mjs production   the real addresses. Asks for "go live"
 *   node scripts/release/edge.mjs production v1.2.0   the same without asking, for a tag on main that
 *                                              the server already runs
 * Needs CLOUDFLARE_ACCOUNT_ID, so that a login to another account is never used by mistake, and
 * FLICKER_LINK_PREVIEW or FLICKER_LINK_PRODUCTION: the id of the private link (VPC service).
 * FLICKER_STORE_PREVIEW or FLICKER_STORE_PRODUCTION: the id of the KV store where the public site
 * keeps a copy of its legal pages (docs/LAUNCH.md).
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OUT = join(ROOT, 'tmp/release/edge');
const WRANGLER = 'wrangler@4.177.0';
const COMPATIBILITY_DATE = '2026-12-01';
/** App folder and its Cloudflare project. */
export const SITES = {
  site: 'flicker-site',
  web: 'flicker-app',
  order: 'flicker-order',
  admin: 'flicker-admin',
};
export const TARGETS = {
  preview: {
    worker: 'flicker-api-preview',
    branch: 'preview',
    link: 'FLICKER_LINK_PREVIEW',
    store: 'FLICKER_STORE_PREVIEW',
  },
  production: {
    worker: 'flicker-api',
    branch: 'main',
    link: 'FLICKER_LINK_PRODUCTION',
    store: 'FLICKER_STORE_PRODUCTION',
  },
};
/** The public site's pages whose words are published from the admin panel. */
const LEGAL_PAGES = ['privacy', 'terms', 'refunds'];
const NO_ID = '00000000000000000000000000000000';

export function workerConfig(target, linkId) {
  return {
    name: TARGETS[target].worker,
    main: 'worker.mjs',
    compatibility_date: COMPATIBILITY_DATE,
    // No address of its own. Without this, anyone could call it past the sites.
    workers_dev: false,
    preview_urls: false,
    vpc_services: [{ binding: 'SERVER', service_id: linkId }],
    // Logs hold addresses of visitors, so they stay off.
    observability: { enabled: false },
  };
}

/**
 * Both kinds of deployment are named, so a preview can never reach the real server: a preview
 * without its own binding would take the production one.
 */
export function siteConfig(project, stores = {}) {
  const bindings = (target) => ({
    services: [{ binding: 'API', service: TARGETS[target].worker }],
    ...(project === SITES.site
      ? { kv_namespaces: [{ binding: 'LEGAL', id: stores[target] ?? NO_ID }] }
      : {}),
  });
  return {
    name: project,
    pages_build_output_dir: './public',
    compatibility_date: COMPATIBILITY_DATE,
    ...bindings('preview'),
    env: { preview: bindings('preview'), production: bindings('production') },
  };
}

/** The headers `_headers` puts on every page, for the pages a Function sends itself. */
export function pageHeaders(headers) {
  const everyPage = headers.split('\n\n')[0].trim().split('\n').slice(1);
  return Object.fromEntries(everyPage.map((line) => /^\s+([\w-]+): (.*)$/.exec(line)?.slice(1)));
}

/**
 * For an address it does not have, Cloudflare Pages sends the app's first page as if all was well. A
 * browser that asks for a script while a release spreads would take that for the script. With this
 * file it hears 404 for everything under /assets/.
 */
function addMissingAnswer(dir) {
  mkdirSync(join(dir, 'public/assets'), { recursive: true });
  writeFileSync(
    join(dir, 'public/assets/404.html'),
    '<!doctype html><html lang="en"><title>Not here</title><p>This file is not here.</p></html>\n',
  );
}

function addLegalPages(dir, headers) {
  cpSync(join(ROOT, 'infra/edge/legal.mjs'), join(dir, 'legal.mjs'));
  for (const page of LEGAL_PAGES) {
    writeFileSync(
      join(dir, `functions/${page}.js`),
      `import { legalPage } from '../legal.mjs';\n` +
        `const handle = legalPage('${page}', ${JSON.stringify(pageHeaders(headers))});\n` +
        `export const onRequestGet = handle;\n` +
        `export const onRequestHead = handle;\n`,
    );
  }
  const routes = JSON.parse(readFileSync(join(dir, 'public/_routes.json'), 'utf8'));
  routes.include.push(...LEGAL_PAGES.map((page) => `/${page}`));
  json(join(dir, 'public/_routes.json'), routes);
}

/**
 * A site whose pages hold no scripts, such as the public one, gets a policy that allows none, nor
 * any outside request. Decided from the built pages, so it cannot drift from them.
 */
export function headersFor(headers, pages) {
  if (pages.some((html) => /<script\b/i.test(html))) return headers;
  return headers
    .replace(
      /Content-Security-Policy: .*/,
      "Content-Security-Policy: default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    )
    .replace('camera=(self)', 'camera=()');
}

const json = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

function run(command, args, cwd = ROOT) {
  const { status } = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(' ')} failed`);
}

/**
 * Cloudflare now and then refuses an upload that it takes a moment later, and a release must not stop
 * half way for that. To upload the same files again changes nothing.
 */
export async function onceMore(upload, waitMs = 5_000) {
  try {
    upload();
  } catch (e) {
    console.error(`${e.message}. Once more in a moment`);
    await new Promise((done) => setTimeout(done, waitMs));
    upload();
  }
}

export function assembleEdge(target, linkId, stores) {
  rmSync(OUT, { recursive: true, force: true });
  const from = (name) => join(ROOT, 'infra/edge', name);
  mkdirSync(join(OUT, 'worker'), { recursive: true });
  cpSync(from('worker.mjs'), join(OUT, 'worker/worker.mjs'));
  json(join(OUT, 'worker/wrangler.json'), workerConfig(target, linkId));
  for (const [app, project] of Object.entries(SITES)) {
    const dist = join(ROOT, 'apps', app, 'dist');
    if (!existsSync(join(dist, 'index.html'))) throw new Error(`apps/${app} is not built`);
    const dir = join(OUT, project);
    cpSync(dist, join(dir, 'public'), { recursive: true });
    cpSync(from('_routes.json'), join(dir, 'public/_routes.json'));
    const pages = globSync('**/*.html', { cwd: dist }).map((f) =>
      readFileSync(join(dist, f), 'utf8'),
    );
    const headers =
      headersFor(readFileSync(from('_headers'), 'utf8'), pages) +
      // Only the staff app has a payment page, the one page that may load a script from outside.
      (app === 'web' ? readFileSync(from('_headers_pay'), 'utf8') : '');
    writeFileSync(join(dir, 'public/_headers'), headers);
    addMissingAnswer(dir);
    mkdirSync(join(dir, 'functions/api'), { recursive: true });
    cpSync(from('function.mjs'), join(dir, 'functions/api/[[path]].js'));
    if (project === SITES.site) addLegalPages(dir, headers);
    json(join(dir, 'wrangler.json'), siteConfig(project, stores));
  }
}

async function confirmProduction(version, account) {
  if (!process.stdin.isTTY) throw new Error('Name a released tag, or run this by hand');
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await ask.question(
    `This changes the real addresses to ${version},\nin the Cloudflare account ${account}.\nType "go live" to continue: `,
  );
  ask.close();
  if (answer.trim() !== 'go live') throw new Error('Nothing was deployed');
}

async function main(target, tag) {
  if (target !== 'build' && !(target in TARGETS))
    throw new Error('Use build, preview or production');
  if (tag !== undefined && target !== 'production') throw new Error('Only production takes a tag');
  const linkName = target === 'build' ? undefined : TARGETS[target].link;
  const linkId = linkName ? process.env[linkName] : '00000000-0000-0000-0000-000000000000';
  if (!/^[0-9a-f-]{32,36}$/.test(linkId ?? '')) throw new Error(`${linkName} is not set`);
  // Wrangler uses the account of whoever is signed in, unless this names one.
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (target !== 'build' && !/^[0-9a-f]{32}$/.test(account ?? '')) {
    throw new Error('CLOUDFLARE_ACCOUNT_ID is not set');
  }
  const stores = {};
  if (target !== 'build') {
    const storeName = TARGETS[target].store;
    const storeId = process.env[storeName];
    if (!/^[0-9a-f]{32}$/.test(storeId ?? '')) throw new Error(`${storeName} is not set`);
    stores[target] = storeId;
  }
  if (target === 'production') {
    // The repo is public and names neither, so a forgotten one would only show on the live site.
    for (const name of ['SITE_NAME', 'SITE_URL', 'SITE_APP_URL']) {
      if (!process.env[name]?.trim()) throw new Error(`${name} is not set`);
    }
  }
  if (target !== 'build') refuseUnsaved();
  const version = commitVersion();
  if (target === 'production' && tag === undefined) await confirmProduction(version, account);
  if (tag !== undefined) {
    const problem = releaseProblem(tag) ?? (await serverProblem(process.env.SITE_APP_URL, version));
    if (problem) throw new Error(`${problem}. Nothing was deployed`);
  }

  run('pnpm', ['-r', '--filter', './apps/*', 'build']);
  assembleEdge(target === 'build' ? 'preview' : target, linkId, stores);
  run('node', ['scripts/release/pages-check.mjs']);
  if (target === 'build') return;

  // The Worker first: the sites need it to exist.
  await onceMore(() => run('pnpm', ['dlx', WRANGLER, 'deploy'], join(OUT, 'worker')));
  for (const project of Object.values(SITES)) {
    // prettier-ignore
    const args = ['dlx', WRANGLER, 'pages', 'deploy', '--branch', TARGETS[target].branch,
      '--commit-hash', version.slice(-12), '--commit-message', version, '--commit-dirty=true'];
    await onceMore(() => run('pnpm', args, join(OUT, project)));
  }
  console.log(`${version} is on ${target}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv[2], process.argv[3]).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
