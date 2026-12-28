import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** The lines of a settings file, without comments, split into words. */
const lines = (name) =>
  readFileSync(new URL(name, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim() && !line.startsWith('#'))
    .map((line) => line.trim().split(/\s+/));

it('lets each Linux user act only as its own database roles', () => {
  const allowed = {};
  for (const [, user, role] of lines('./pg_ident.conf')) (allowed[user] ??= []).push(role);
  // The API must never read as flicker_backup, which sees every restaurant, or change tables.
  expect(allowed).toEqual({
    flicker: ['flicker_app', 'flicker_auth', 'flicker_admin', 'flicker_jobs'],
    'flicker-migrate': ['flicker_owner'],
    'flicker-backup': ['flicker_backup'],
  });
});

it('opens the databases only on this machine, and only by Linux user', () => {
  for (const [type, , , method] of lines('./pg_hba.conf')) {
    expect([type, method]).toEqual(['local', 'peer']);
  }
  expect(lines('./postgres.conf')).toContainEqual(['listen_addresses', '=', "''"]);
});
