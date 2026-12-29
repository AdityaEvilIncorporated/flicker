import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SETUP = readFileSync(new URL('./setup.sh', import.meta.url), 'utf8');
const take = (name) => {
  const found = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, 'm').exec(SETUP);
  if (!found) throw new Error(`${name} is not there`);
  return found[0];
};
const run = (script) => {
  const { status, stdout, stderr } = spawnSync('bash', ['-c', `set -euo pipefail\n${script}`], {
    encoding: 'utf8',
  });
  return { status, did: stdout.trim().split('\n').filter(Boolean), said: stderr };
};

describe('the new rules for who may use the database', () => {
  const update = (wrong) =>
    run(`
      runuser() { case "$*" in
        *pg_hba_file_rules*pg_ident_file_mappings*) echo '${wrong}' ;;
        *pending_restart*) echo 0 ;;
        *) date +%s%N ;;
      esac; }
      systemctl() { echo "$*"; }
      ${take('update_database')}
      update_database`);

  it('are read without a restart', () => {
    expect(update('')).toMatchObject({
      status: 0,
      did: ['start postgresql@16-main', 'reload postgresql@16-main'],
    });
  });

  it('stop setup with a plain message when they are wrong', () => {
    const { status, did, said } = update('pg_hba.conf, line 6: invalid authentication method');
    expect([status, did]).toEqual([1, ['start postgresql@16-main']]);
    expect(said).toContain('line 6: invalid authentication method\nSetup stopped.');
  });
});

describe('the API after a setup', () => {
  const start = ({ there = '', active = false, healthy = true }) =>
    run(`
      there=' ${there} '
      # The files of the server, without a server.
      check() { [[ "$there" == *" $1 "* ]]; }
      systemctl() { case "$1" in
        is-active) ${active} ;;
        start) echo "start $2" ;;
      esac; }
      curl() { ${healthy}; }
      sleep() { :; }
      ${take('start_api').replace(/\[ -[ef] (\S+) \]/g, 'check $1')}
      start_api`);
  const INSTALLED = '/opt/flicker/current /etc/flicker/api.env';

  it('is started when a repaired database had stopped it', () => {
    expect(start({ there: INSTALLED })).toMatchObject({
      status: 0,
      did: ['The API was stopped. Starting it', 'start flicker-api'],
    });
  });

  it('is left alone while it runs, or before the first release', () => {
    expect(start({ there: INSTALLED, active: true })).toMatchObject({ status: 0, did: [] });
    expect(start({})).toMatchObject({ status: 0, did: [] });
  });

  it('is not called ready when it does not answer', () => {
    const { status, said } = start({ there: INSTALLED, healthy: false });
    expect(status).toBe(1);
    expect(said).toContain('the API does not run');
  });

  it('stays closed after a restore that was cut off', () => {
    const { status, did, said } = start({
      there: `${INSTALLED} /etc/flicker/restore-unfinished`,
    });
    expect([status, did]).toEqual([1, []]);
    expect(said).toContain('Restore again');
  });
});
