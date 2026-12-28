export const HOST_COOKIE_PREFIX = '__Host-';

export const AUTH_COOKIE_NAMES = {
  sessionToken: '__Host-flicker.session_token',
  sessionData: '__Host-flicker.session_data',
  dontRemember: '__Host-flicker.dont_remember',
  twoFactor: '__Host-flicker.two_factor',
  trustDevice: '__Host-flicker.trust_device',
  accountData: '__Host-flicker.account_data',
} as const;

export const HOST_COOKIE_ATTRIBUTES = {
  secure: true,
  httpOnly: true,
  sameSite: 'lax' as const,
  path: '/',
};

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const DOMAIN_ATTR_RE = /^domain(?:\s*=|$)/;

/** Formats a `__Host-` session Set-Cookie value with no Domain attribute (D-005). */
export function buildSessionSetCookieHeader(signedValue: string, maxAgeSeconds: number): string {
  if (signedValue.length === 0 || signedValue.includes(';') || hasControlChars(signedValue)) {
    throw new Error('Invalid cookie value');
  }
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 0) {
    throw new Error('Invalid cookie max-age');
  }
  return `${AUTH_COOKIE_NAMES.sessionToken}=${signedValue}; Max-Age=${maxAgeSeconds}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

/** Formats an expiring `__Host-` cookie header with no Domain attribute (D-005). */
export function buildClearCookieHeader(cookieName: string): string {
  if (
    !cookieName.startsWith(HOST_COOKIE_PREFIX) ||
    cookieName.includes(';') ||
    hasControlChars(cookieName)
  ) {
    throw new Error('Auth cookies must use the __Host- prefix');
  }
  return `${cookieName}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

/**
 * Verifies every Set-Cookie header satisfies the `__Host-` contract (D-005):
 * `__Host-` prefix, `Secure`, `HttpOnly`, `Path=/`, `SameSite=Lax`, and no `Domain`.
 */
export function assertHostSetCookieHeader(header: string): void {
  if (hasControlChars(header)) {
    throw new Error('Invalid Set-Cookie header');
  }
  const parts = header.split(';').map((part) => part.trim());
  const first = parts[0] ?? '';
  const eqIdx = first.indexOf('=');
  if (eqIdx <= 0) {
    throw new Error('Malformed Set-Cookie header');
  }
  const name = first.slice(0, eqIdx);
  if (!name.startsWith(HOST_COOKIE_PREFIX)) {
    throw new Error('Auth cookie must use __Host- prefix');
  }

  let hasSecure = false;
  let hasHttpOnly = false;
  let hasRootPath = false;
  let hasSameSite = false;

  for (let i = 1; i < parts.length; i++) {
    const rawAttr = parts[i] ?? '';
    const lower = rawAttr.toLowerCase();
    if (DOMAIN_ATTR_RE.test(lower)) {
      throw new Error('Auth cookie must not set Domain');
    }
    if (lower === 'secure') hasSecure = true;
    if (lower === 'httponly') hasHttpOnly = true;
    if (lower === 'path=/') hasRootPath = true;
    if (lower === 'samesite=lax' || lower === 'samesite=strict') hasSameSite = true;
  }

  if (!hasSecure || !hasHttpOnly || !hasRootPath || !hasSameSite) {
    throw new Error('Auth cookie is missing required __Host- attributes');
  }
}

/** Copies verified `__Host-` Set-Cookie headers from a Better Auth response to Hono headers. */
export function copyVerifiedSetCookies(
  source: Headers,
  append: (name: string, value: string) => void,
): void {
  const setCookies = source.getSetCookie();
  for (const header of setCookies) {
    assertHostSetCookieHeader(header);
    append('Set-Cookie', header);
  }
}
