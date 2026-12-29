import type { RecordIdSkipRoute } from '../src/record-id';

/**
 * Complete manifest of Better Auth API keys reviewed for better-auth@1.7.32 with emailOTP and
 * twoFactor plugins (L-068). If an upgrade or plugin adds/removes an endpoint, the manifest test
 * fails until a reviewer inspects the change.
 */
export const KNOWN_BETTER_AUTH_ENDPOINTS = [
  'accountInfo',
  'callbackOAuth',
  'changeEmail',
  'changeEmailEmailOTP',
  'changePassword',
  'checkVerificationOTP',
  'createVerificationOTP',
  'deleteUser',
  'deleteUserCallback',
  'disableTwoFactor',
  'enableTwoFactor',
  'error',
  'forgetPasswordEmailOTP',
  'generateBackupCodes',
  'generateTOTP',
  'getAccessToken',
  'getSession',
  'getTOTPURI',
  'getVerificationOTP',
  'linkSocialAccount',
  'listSessions',
  'listUserAccounts',
  'ok',
  'refreshToken',
  'requestEmailChangeEmailOTP',
  'requestPasswordReset',
  'requestPasswordResetCallback',
  'requestPasswordResetEmailOTP',
  'resetPassword',
  'resetPasswordEmailOTP',
  'revokeOtherSessions',
  'revokeSession',
  'revokeSessions',
  'sendTwoFactorOTP',
  'sendVerificationEmail',
  'sendVerificationOTP',
  'setPassword',
  'signInEmail',
  'signInEmailOTP',
  'signInSocial',
  'signOut',
  'signUpEmail',
  'unlinkAccount',
  'updateSession',
  'updateUser',
  'verifyBackupCode',
  'verifyEmail',
  'verifyEmailOTP',
  'verifyPassword',
  'verifyTOTP',
  'verifyTwoFactorOTP',
  'viewBackupCodes',
] as const;

export interface ExposedAuthRoute {
  readonly method: 'GET' | 'POST';
  readonly path: string;
}

/** Explicit allowlist of `/api/auth/*` endpoints mounted by Flicker (L-068). */
export const EXPOSED_AUTH_ROUTES = [
  { method: 'POST', path: '/api/auth/email-otp/send' },
  { method: 'POST', path: '/api/auth/email-otp/verify' },
  { method: 'POST', path: '/api/auth/signup/send' },
  { method: 'POST', path: '/api/auth/signup/verify' },
  { method: 'POST', path: '/api/auth/two-factor/setup' },
  { method: 'POST', path: '/api/auth/two-factor/confirm' },
  { method: 'POST', path: '/api/auth/two-factor/verify-totp' },
  { method: 'POST', path: '/api/auth/two-factor/recover' },
  { method: 'POST', path: '/api/auth/two-factor/recovery-codes' },
  { method: 'POST', path: '/api/auth/select-tenant' },
  { method: 'GET', path: '/api/auth/session' },
  { method: 'POST', path: '/api/auth/sign-out' },
  { method: 'POST', path: '/api/auth/sign-out-everywhere' },
] as const satisfies readonly ExposedAuthRoute[];

/** Exact state-changing auth routes exempt from X-Record-Id (Origin + body limits still apply). */
export const AUTH_SKIP_RECORD_ID_ROUTES: readonly RecordIdSkipRoute[] = EXPOSED_AUTH_ROUTES.filter(
  (route) => route.method === 'POST',
).map((route) => ({ method: route.method, path: route.path }));
