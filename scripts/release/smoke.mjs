/**
 * Checks a release from outside, the way a visitor reaches it. Changes nothing.
 *   node scripts/release/smoke.mjs https://first.address https://second.address ...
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

const get = (url, options) =>
  fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000), ...options });

const sites = process.argv.slice(2);
if (!sites.length) {
  console.error('Give one or more addresses');
  process.exit(2);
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
