import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
const SERVER = read('infra/server/flicker.sh');
const MAC = read('scripts/release/server.sh');

/** One function out of a script, so that it can be tried without a server or an owner. */
function take(script, name) {
  const found = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, 'm').exec(script);
  if (!found) throw new Error(`${name} is not there`);
  return found[0];
}
const bash = (script, input) =>
  spawnSync('bash', ['-c', `set -euo pipefail\n${script}`], { encoding: 'utf8', input });

describe('typing the names on the Mac', () => {
  const list = 'flicker_control  9 MB, 3 restaurants\nflicker_data  90 MB, last entry today';
  const type = (answers) =>
    bash(
      `${take(MAC, 'type_names')}\ntype_names '${list}' 'Set aside'\nprintf 'SENT:%s' "$typed"`,
      answers,
    );

  it('goes on only when every name was typed', () => {
    expect(type('flicker_control\nflicker_data\n').stdout).toContain(
      'SENT:flicker_control\nflicker_data\n',
    );
  });

  it.each(['\n', 'yes\n', 'flicker_data\nflicker_control\n', 'flicker_control\nflicker\n', ''])(
    'stops at %j',
    (answers) => {
      const { status, stdout } = type(answers);
      expect(status).not.toBe(0);
      expect(stdout).not.toContain('SENT');
    },
  );
});

describe('dropping databases on the server', () => {
  const OLD = 'flicker_data_before_20261228110000';
  const pattern = /^SET_ASIDE=.*$/m.exec(SERVER)[0];
  const drop = (names, postgres = `echo ${OLD}`, finished = 'return 0') =>
    bash(
      `die() { echo "$1" >&2; exit 1; }
       sql() { echo "SQL:$1"; }
       names_set_aside() { ${postgres}; }
       restore_finished() { ${finished}; }
       ${pattern}
       ${take(SERVER, 'drop_old')}
       drop_old`,
      names,
    );

  it('drops one that a restore has set aside, by its name', () => {
    expect(drop(`${OLD}\n`).stdout).toContain(`SQL:DROP DATABASE ${OLD}`);
  });

  it.each([
    '',
    'flicker_data\n',
    'flicker_control\n',
    'postgres\n',
    'flicker_data_before_20270101000000\n',
    `${OLD}\nflicker_data\n`,
    `${OLD};x\n`,
  ])('drops nothing for %j', (names) => {
    const { status, stdout } = drop(names);
    expect(status).not.toBe(0);
    expect(stdout).not.toContain('SQL:');
  });

  it('drops nothing while a restore is unfinished', () => {
    const { status, stdout } = drop(`${OLD}\n`, `echo ${OLD}`, 'return 1');
    expect([status, stdout]).toEqual([1, '']);
  });

  it.each([
    ['worked', '/nonexistent/file', 'echo t', 0],
    ['was cut off', '/', 'echo t', 1],
    ['left a login closed or a database missing', '/nonexistent/file', 'echo f', 1],
    ['cannot be asked about', '/nonexistent/file', 'return 1', 1],
  ])('knows when a restore %s', (_, mark, answer, status) => {
    const script = `UNFINISHED=${mark}; LOGINS=x; sql() { ${answer}; }
      ${take(SERVER, 'restore_finished')}
      restore_finished || exit 1`;
    expect(bash(script).status).toBe(status);
  });

  it('drops nothing when Postgres does not answer', () => {
    expect(drop(`${OLD}\n`, 'return 1').stdout).not.toContain('SQL:');
  });
});

describe('putting the old databases back', () => {
  /** A Postgres with only names in it, a file for each, that refuses its first questions. */
  const run = (there, refusals) =>
    bash(`cd "$(mktemp -d)"; touch ${there}; echo ${refusals} >../refusals.$$
      sleep() { :; }
      sql() {
        local left; left=$(cat ../refusals.$$)
        [ "$left" = 0 ] || { echo $((left - 1)) >../refusals.$$; return 1; }
        case "$1" in
          DROP*) set -- $1; rm -f "./$5" ;;
          ALTER*) set -- $1; mv "$3" "$6" ;;
          *count*) ls | grep -cx "$(echo "$1" | grep -o 'flicker_[a-z0-9_]*')" || true ;;
        esac
      }
      put_back_names=' flicker_control flicker_data' new_names='' stamp=1
      ${take(SERVER, 'wait_for_postgres')}
      ${take(SERVER, 'put_back')}
      wait_for_postgres && put_back
      rm -f ../refusals.$$
      ls`);

  it('waits for a Postgres that is starting again', () => {
    const { status, stdout } = run(
      'flicker_control flicker_control_before_1 flicker_data_before_1',
      20,
    );
    expect([status, stdout]).toEqual([0, 'flicker_control\nflicker_data\n']);
  });

  it('leaves alone what was never renamed', () => {
    expect(run('flicker_control_before_1 flicker_data', 0).stdout).toBe(
      'flicker_control\nflicker_data\n',
    );
  });
});

it.each(['backup', 'deleted'])('%s: the good run is noted last, after the copy', (name) => {
  const steps = read(`infra/server/systemd/flicker-${name}.service`)
    .split('\n')
    .filter((line) => line.startsWith('ExecStart='));
  expect(steps.at(-1)).toBe(`ExecStart=-/usr/bin/touch -c /var/lib/flicker-status/${name}`);
  expect(steps.at(-2)).toContain('copy-backup.mjs');
});
