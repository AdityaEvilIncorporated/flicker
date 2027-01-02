import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  headersFor,
  onceMore,
  pageHeaders,
  SITES,
  siteConfig,
  TARGETS,
  workerConfig,
} from './edge.mjs';

const script = fileURLToPath(new URL('./edge.mjs', import.meta.url));

describe('an upload', () => {
  /** Refused the first so many times. */
  const upload = (refused) => {
    const work = () => {
      work.tries += 1;
      if (work.tries <= refused) throw new Error('Refused');
    };
    work.tries = 0;
    return work;
  };

  it('is tried once more when it is refused, and then stops the release', async () => {
    const [good, late, bad] = [upload(0), upload(1), upload(9)];
    await onceMore(good, 0);
    await onceMore(late, 0);
    await expect(onceMore(bad, 0)).rejects.toThrow('Refused');
    expect([good.tries, late.tries, bad.tries]).toEqual([1, 2, 2]);
  });
});

describe('release settings', () => {
  it('gives the Worker no public address', () => {
    for (const target of Object.keys(TARGETS)) {
      const config = workerConfig(target, 'id');
      expect(config.workers_dev).toBe(false);
      expect(config.preview_urls).toBe(false);
      expect(config).not.toHaveProperty('routes');
    }
  });

  it('never lets a preview reach the real server', () => {
    for (const project of Object.values(SITES)) {
      const { env, services } = siteConfig(project);
      expect(env.production.services[0].service).toBe('flicker-api');
      expect(env.preview.services[0].service).toBe('flicker-api-preview');
      expect(services[0].service).toBe('flicker-api-preview');
    }
  });

  it('gives only the public site a store, a separate one for previews', () => {
    const stores = { preview: 'a', production: 'b' };
    const { env } = siteConfig(SITES.site, stores);
    expect(env.preview.kv_namespaces).toEqual([{ binding: 'LEGAL', id: 'a' }]);
    expect(env.production.kv_namespaces).toEqual([{ binding: 'LEGAL', id: 'b' }]);
    expect(siteConfig(SITES.admin, stores).env.production).not.toHaveProperty('kv_namespaces');
  });

  it('sends the pages a Function makes with the same security headers', () => {
    const all = readFileSync(new URL('../../infra/edge/_headers', import.meta.url), 'utf8');
    const headers = pageHeaders(headersFor(all, ['<p>one</p>']));
    expect(headers['Content-Security-Policy']).toContain("default-src 'none'");
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(Object.keys(headers)).toHaveLength(7);
  });

  it('allows no scripts at all on a site that has none', () => {
    const all = readFileSync(new URL('../../infra/edge/_headers', import.meta.url), 'utf8');
    const strict = headersFor(all, ['<p>one</p>', '<p>two</p>']);
    expect(strict).toContain("default-src 'none'");
    expect(strict).not.toMatch(/script-src|connect-src|camera=\(self\)/);
    expect(headersFor(all, ['<p>one</p>', '<script src="/a.js"></script>'])).toBe(all);
  });

  it('deploys nowhere without naming the Cloudflare account', () => {
    const env = { ...process.env, FLICKER_LINK_PREVIEW: '0'.repeat(32) };
    delete env.CLOUDFLARE_ACCOUNT_ID;
    const result = spawnSync('node', [script, 'preview'], { env });
    expect(result.status).toBe(1);
    expect(String(result.stderr)).toContain('CLOUDFLARE_ACCOUNT_ID');
  });

  it('does not deploy to production without a person at the keyboard', () => {
    const env = {
      ...process.env,
      FLICKER_LINK_PRODUCTION: '0'.repeat(32),
      FLICKER_STORE_PRODUCTION: '0'.repeat(32),
      CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32),
      SITE_NAME: 'x',
      SITE_URL: 'x',
      SITE_APP_URL: 'x',
    };
    // A copy without changes, so the test also reaches this step while work is unsaved.
    const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }) !== '';
    const result = spawnSync('node', [script, 'production'], { env, input: 'go live\n' });
    expect(result.status).toBe(1);
    expect(String(result.stderr)).toContain(dirty ? 'Commit' : 'Name a released tag');
    const wrongTag = spawnSync('node', [script, 'production', 'v0.0.0'], { env });
    expect(wrongTag.status).toBe(1);
    expect(String(wrongTag.stderr)).toContain(dirty ? 'Commit' : 'The tag v0.0.0 is not here');
  });
});
