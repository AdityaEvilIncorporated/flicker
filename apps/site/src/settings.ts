/** Everything that names this deployment. Comes from build settings, never from the code. */
export type Settings = {
  name: string;
  url?: string | undefined;
  appUrl?: string | undefined;
  email?: string | undefined;
  phone?: string | undefined;
  year: number;
};

/** Where an owner signs up. Nothing in a build that does not know the staff app. */
export const signupUrl = ({ appUrl }: Settings) =>
  appUrl && `${appUrl.replace(/\/+$/, '')}/#signup`;

export function readSettings(env: Record<string, string | undefined>, now = new Date()): Settings {
  const read = (key: string) => env[key]?.trim() || undefined;
  return {
    name: read('SITE_NAME') ?? 'Flicker',
    url: read('SITE_URL')?.replace(/\/+$/, ''),
    appUrl: read('SITE_APP_URL'),
    email: read('SITE_EMAIL'),
    phone: read('SITE_PHONE'),
    year: now.getFullYear(),
  };
}
