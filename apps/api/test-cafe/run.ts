import { readFileSync } from 'node:fs';
import { text } from 'node:stream/consumers';
import { openDatabase } from '@flicker/db';
import { z } from 'zod';
import { docks } from '../src/docks';
import { ROLES } from './data';
import { makeTestCafe } from './fill';

/** Runs on the server as the API's own user (scripts/release/test-cafe.mjs). Reads from stdin. */

const input = z.strictObject({
  email: z.email().toLowerCase(),
  pins: z.record(z.enum(ROLES), z.string().regex(/^\d{4}$/)),
  /** The release this was built from: another one may keep its records differently. */
  commit: z.string().regex(/^[0-9a-f]{12}$/),
});
function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const say = (what: string) => void process.stdout.write(`${what}\n`);

const opened: { close(): Promise<void> }[] = [];
const open = (name: string) => {
  const db = openDatabase(env(name), { max: 2 });
  opened.push(db);
  return db;
};
try {
  const { email, pins, commit } = input.parse(JSON.parse(await text(process.stdin)));
  const running = readFileSync('/opt/flicker/current/VERSION', 'utf8').trim();
  if (!running.endsWith(`-${commit}`)) throw new Error(`The server runs ${running}, not ${commit}`);
  const done = await makeTestCafe({
    databases: {
      control: open('FLICKER_CONTROL_URL'),
      data: open('FLICKER_DATA_URL'),
      signup: open('FLICKER_AUTH_URL'),
      admin: open('FLICKER_ADMIN_URL'),
    },
    docks,
    secret: env('FLICKER_AUTH_SECRET'),
    origin: env('FLICKER_AUTH_BASE_URL'),
    email,
    pins,
    say,
    waitMs: 90_000,
  });
  for (const what of done.kept) say(`Left as it is: ${what}`);
  say(
    done.waitsForYes
      ? 'Ready. The owner signs in by email and accepts the agreement, and then everything works.'
      : 'Ready.',
  );
} catch (e) {
  // Only first lines: the rest of a database error holds what was being saved.
  const first = (x: unknown) => (x instanceof Error ? x.message.split('\n')[0] : undefined);
  const why = [first(e), first(e instanceof Error ? e.cause : undefined)].filter(Boolean);
  process.stderr.write(`${e instanceof z.ZodError ? 'The input is not right' : why.join(': ')}\n`);
  process.exitCode = 1;
} finally {
  await Promise.all(opened.map((db) => db.close()));
}
