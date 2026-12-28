import { randomUUID } from 'node:crypto';
import pg from 'pg';

/**
 * Makes someone a superadmin, or gives the right back to one who lost it. Only for whoever runs the
 * server: everyone else on the team is added in the admin panel. `url` is `flicker_owner` on the
 * control database.
 */
export async function makeSuperadmin(
  url: string,
  person: { readonly email: string; readonly name: string },
): Promise<void> {
  const email = person.email.trim().normalize('NFC').toLowerCase();
  const name = person.name.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('This is not an email address');
  if (name.length < 1 || name.length > 60) throw new Error('The name must have 1 to 60 characters');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      // Better Auth cannot sign in an address it calls unverified: it makes a row with an id that is
      // no uuid. The code sent to the address proves it anyway, at every sign-in.
      `INSERT INTO auth_users (id, email, email_verified, name, account_kind)
       VALUES ($1, $2, true, $3, 'admin')
       ON CONFLICT (email) DO NOTHING`,
      [randomUUID(), email, name],
    );
    const { rows } = await client.query<{ id: string; account_kind: string }>(
      'SELECT id, account_kind FROM auth_users WHERE email = $1 FOR UPDATE',
      [email],
    );
    const user = rows[0];
    // Turning an owner's sign-in into an admin's would lock them out of their restaurant.
    if (user?.account_kind !== 'admin') {
      throw new Error('A restaurant owner uses this address. Take another one.');
    }
    await client.query(
      `INSERT INTO admin_members (user_id, level) VALUES ($1, 'superadmin')
       ON CONFLICT (user_id) DO UPDATE SET level = 'superadmin', active = true, updated_at = now()`,
      [user.id],
    );
    await client.query(
      `INSERT INTO admin_log (id, user_id, action) VALUES ($1, $2, 'team.superadmin_from_server')`,
      [randomUUID(), user.id],
    );
    await client.query('COMMIT');
  } finally {
    // Closing the connection undoes whatever was not committed.
    await client.end();
  }
}
