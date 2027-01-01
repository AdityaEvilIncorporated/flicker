import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { releaseProblem, serverProblem } from './released.mjs';

let repo;
const git = (...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
const commit = (text) => {
  writeFileSync(join(repo, 'file'), text);
  git('add', '.');
  git('commit', '-q', '-m', text);
};

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'released-'));
  git('init', '-q', '-b', 'work');
  commit('one');
  git('tag', 'v1.0.0');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  commit('two');
  git('tag', 'v1.1.0');
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('a released version', () => {
  it('is a tag on main, with this folder exactly there', () => {
    expect(releaseProblem('v1.0.0', repo)).toBe('This folder is not at v1.0.0');
    git('checkout', '-q', 'v1.0.0');
    expect(releaseProblem('v1.0.0', repo)).toBeUndefined();
    writeFileSync(join(repo, 'file'), 'changed');
    expect(releaseProblem('v1.0.0', repo)).toContain('not committed');
    git('checkout', '-q', '--', 'file');
  });

  it('is nothing else', () => {
    expect(releaseProblem('v1.1.0', repo)).toBe('v1.1.0 is not on main');
    expect(releaseProblem('v9.9.9', repo)).toContain('is not here');
    for (const tag of [undefined, '', 'main', 'v1.0.0\nv1.1.0', '--help', 'v1.0']) {
      expect(releaseProblem(tag, repo)).toContain('must look like');
    }
  });
});

describe('the server before the sites', () => {
  const says =
    (body, status = 200) =>
    async () =>
      Response.json(body, { status });
  const ask = (get) => serverProblem('https://app.example.test', 'a-1', get);

  it('must run the same version', async () => {
    expect(await ask(says({ version: 'a-1' }))).toBeUndefined();
    expect(await ask(says({ version: 'a-2' }))).toContain('another version');
    expect(await ask(says(null))).toContain('another version');
    expect(await ask(says({}, 404))).toContain('older version');
    expect(await ask(says({}, 503))).toContain('503');
    expect(await ask(() => Promise.reject(new Error('down')))).toBe('The server does not answer');
  });
});
