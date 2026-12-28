import { spawn, spawnSync } from 'node:child_process';
import { chownSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll } from 'vitest';
import { MIGRATIONS, migrate } from '../migrate';
import { setup, type RoleName } from '../setup';

export interface TestCluster {
  /** An address for one role. `postgres` is the superuser: only for making up test rows. */
  url(role: RoleName | 'postgres' | 'provider', database: 'control' | 'data' | 'postgres'): string;
  stop(): Promise<void>;
}

async function binaries(): Promise<{ initdb: string; postgres: string }> {
  return import(`@embedded-postgres/${process.platform}-${process.arch}`);
}

/** Starts an empty, throwaway Postgres 16 that only this machine can reach, through a socket file. */
export async function startCluster(): Promise<TestCluster> {
  const bin = await binaries();
  const dir = mkdtempSync(join(tmpdir(), 'fdb-'));
  const data = join(dir, 'data');
  mkdirSync(data);
  // Postgres refuses to run as root, which cloud sessions are.
  const nobody = 65534;
  const user = process.getuid?.() === 0 ? { uid: nobody, gid: nobody } : {};
  if ('uid' in user) for (const d of [dir, data]) chownSync(d, nobody, nobody);

  const init = spawnSync(
    bin.initdb,
    ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync'],
    { ...user, cwd: dir, encoding: 'utf8' },
  );
  if (init.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`initdb failed: ${init.stderr || init.error?.message}`);
  }
  // Stops Postgres and removes its files when the input pipe closes, which also happens if the
  // test run is killed. Detached, so that Ctrl-C reaches it only through the pipe.
  // TERM first: the shell starts Postgres deaf to INT until it sets up its own handling.
  const script =
    '"$1" -D "$2/data" -k "$2" -h "" -F & cat; kill -TERM $!; kill -INT $!; wait; rm -rf "$2"';
  const server = spawn('sh', ['-c', script, 'sh', bin.postgres, dir], {
    ...user,
    cwd: '/',
    detached: true,
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let log = '';
  server.stderr.on('data', (d) => (log = (log + d).slice(-2000)));
  const exited = new Promise<void>((resolve) => server.once('close', () => resolve()));

  const url: TestCluster['url'] = (role, database) =>
    `postgres://${role}@${encodeURIComponent(dir)}/${database === 'postgres' ? database : `flicker_${database}`}`;
  const stop = async () => {
    server.stdin.end();
    await exited;
  };

  for (let tries = 0; ; tries++) {
    const client = new pg.Client({ connectionString: url('postgres', 'postgres') });
    try {
      await client.connect();
      // Stands in for the login a hosting company gives: may create roles, is not a superuser.
      await client.query('CREATE ROLE provider LOGIN CREATEROLE CREATEDB');
      await client.end();
      return { url, stop };
    } catch (cause) {
      await client.end().catch(() => undefined);
      if (tries >= 100 || server.exitCode !== null) {
        await stop();
        throw new Error(`Postgres did not start: ${log}`, { cause });
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

export interface TestDatabasesOptions {
  readonly extraDataMigrationDirs?: readonly string[];
}

/** For a test file: a cluster with both databases migrated, removed when the file ends. */
export function testDatabases(options: TestDatabasesOptions = {}): TestCluster {
  let cluster: TestCluster | undefined;
  const dataDirs =
    options.extraDataMigrationDirs && options.extraDataMigrationDirs.length > 0
      ? [MIGRATIONS.data, ...options.extraDataMigrationDirs]
      : MIGRATIONS.data;
  beforeAll(async () => {
    cluster = await startCluster();
    await setup(cluster.url('provider', 'postgres'));
    await migrate(cluster.url('flicker_owner', 'control'), MIGRATIONS.control);
    await migrate(cluster.url('flicker_owner', 'data'), dataDirs);
  }, 60_000);
  afterAll(async () => cluster?.stop(), 30_000);
  return {
    url: (role, database) => {
      if (!cluster) throw new Error('Ask for the address inside a test or beforeAll');
      return cluster.url(role, database);
    },
    stop: async () => cluster?.stop(),
  };
}

/** Runs `work` on one plain connection. */
export async function withClient<T>(url: string, work: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}
