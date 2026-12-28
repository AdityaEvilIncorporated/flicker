import { spawn, type ChildProcess } from 'node:child_process';
import pg from 'pg';

/**
 * The address as environment variables for `pg_dump` and `pg_restore`. In their arguments, the
 * password would be visible to every program on the machine.
 */
export function toolEnv(url: string, database?: string): NodeJS.ProcessEnv {
  const address = new URL(url);
  const client = new pg.Client({ connectionString: url });
  const sslmode = address.searchParams.get('sslmode');
  const sslrootcert = address.searchParams.get('sslrootcert');
  return {
    PATH: process.env['PATH'],
    LC_ALL: 'C',
    PGHOST: client.host,
    PGPORT: String(client.port),
    PGUSER: client.user,
    PGDATABASE: database ?? client.database,
    ...(typeof client.password === 'string' ? { PGPASSWORD: client.password } : {}),
    ...(sslmode !== null ? { PGSSLMODE: sslmode } : {}),
    ...(sslrootcert !== null ? { PGSSLROOTCERT: sslrootcert } : {}),
  };
}

/** The same server and login, another database. */
export function onDatabase(url: string, database: string): string {
  const address = new URL(url);
  address.pathname = `/${database}`;
  return address.href;
}

export async function withClient<T>(url: string, work: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Starts a Postgres tool. `done` rejects unless it ends well, with what it said about why. */
export function startTool(
  name: 'pg_dump' | 'pg_restore',
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  input: 'ignore' | 'pipe',
): { child: ChildProcess; done: Promise<void> } {
  const child = spawn(name, args, { env, stdio: [input, 'pipe', 'pipe'] });
  let said = '';
  child.stderr?.on('data', (d) => (said = (said + d).slice(-2000)));
  const done = new Promise<void>((resolve, reject) => {
    child.once('error', (cause) => reject(new Error(`${name} could not start`, { cause })));
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${name} failed: ${said.trim() || code}`)),
    );
  });
  // Whoever started it also waits for its output, which may fail first.
  done.catch(() => undefined);
  return { child, done };
}
