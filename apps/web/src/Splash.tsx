import { Opening } from '@flicker/ui';

// The name people see, put in when the app is built.
declare const SITE_NAME: string;

/** Shown while the app finds out who is here. */
export const Splash = () => <Opening name={SITE_NAME} />;
