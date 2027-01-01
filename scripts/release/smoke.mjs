/**
 * Checks a release from outside, the way a visitor reaches it. Changes nothing.
 *   node scripts/release/smoke.mjs https://first.address https://second.address ...
 *   node scripts/release/smoke.mjs --launch https://the.public.site https://...
 * `--launch` also fails while a legal page of the first address has no published text.
 */
const wrong = [];

async function check(name, work) {
  try {
    const problem = await work();
    if (problem) wrong.push(`${name}: ${problem}`);
  } catch (e) {
    wrong.push(`${name}: ${e.cause?.code ?? e.message}`);
  }
}

/** Right after a deploy an address can still answer as the release before, for some seconds. */
const PATIENCE_MS = Number(process.env['SMOKE_PATIENCE_MS'] ?? 60_000);
async function patiently(work) {
  const until = Date.now() + PATIENCE_MS;
  for (;;) {
    const problem = await work();
    if (!problem || Date.now() >= until) return problem;
    await new Promise((done) => setTimeout(done, Math.min(5_000, PATIENCE_MS / 4)));
  }
}

const get = (url, options) =>
  fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000), ...options });

const launch = process.argv[2] === '--launch';
const sites = process.argv.slice(launch ? 3 : 2);
if (!sites.length) {
  console.error('Give one or more addresses');
  process.exit(2);
}
// The site cannot go live with a legal page or business details nobody has published. It also fills
// the site's copy.
for (const page of launch ? ['privacy', 'terms', 'refunds'] : []) {
  await check(`${sites[0]} /${page}`, async () => {
    const r = await get(new URL(`/${page}`, sites[0]));
    if (r.status !== 200) return `answered ${r.status}`;
    const html = await r.text();
    if (!html.includes('data-published="yes"')) {
      return 'has no published text. Publish it in the admin panel, under Site pages';
    }
    if (page === 'privacy' && !html.includes('data-business="yes"')) {
      return 'has no published business details. Publish them in the admin panel, under Site pages';
    }
  });
}
for (const site of sites) {
  await check(`${site} page`, async () => {
    const r = await get(site);
    if (r.status !== 200) return `answered ${r.status}`;
    // Only our own pages carry this rule, so a parked or wrong page fails here too.
    if (!r.headers.get('content-security-policy')?.includes("frame-ancestors 'none'")) {
      return 'does not have our security headers';
    }
    if (!/<title>[^<]+<\/title>/.test(await r.text())) return 'has no title';
  });
  await check(`${site} missing file`, () =>
    patiently(async () => {
      // A browser that gets a page for a script, and may keep it, shows an empty page from then on.
      const r = await get(new URL(`/assets/gone-${Date.now()}.js`, site));
      if (r.status !== 404) return `answered ${r.status} instead of 404`;
      if (/max-age=[1-9]|immutable/.test(r.headers.get('cache-control') ?? '')) {
        return 'may be kept by the browser';
      }
    }),
  );
  await check(`${site} server`, async () => {
    const r = await get(new URL('/api/health', site));
    if (r.status !== 200 || !(await r.json()).ok) return `answered ${r.status}`;
    if (!r.headers.get('cache-control')?.includes('no-store')) return 'could be stored on the way';
  });
  await check(`${site} strangers`, async () => {
    const r = await get(new URL('/api/health', site), {
      method: 'POST',
      headers: { Origin: 'https://stranger.invalid' },
    });
    if (r.status !== 403) return `a change from another site was answered ${r.status}`;
  });
}
if (wrong.length) {
  console.error(wrong.join('\n'));
  process.exit(1);
}
console.log(`All good on ${sites.length} addresses`);
