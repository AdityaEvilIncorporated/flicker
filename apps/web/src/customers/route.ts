/** The address of the customer screens. Apart from `format.ts`, as the app needs it at the start. */

export type CustomerRoute =
  { readonly kind: 'list' } | { readonly kind: 'details'; readonly id: string };

export const CUSTOMERS_HASH = '#/customers';

export function customerDetailsHash(id: string): string {
  return `#/customers/${encodeURIComponent(id)}`;
}

export function parseCustomerRoute(hash: string): CustomerRoute | null {
  if (hash === CUSTOMERS_HASH || hash === `${CUSTOMERS_HASH}/`) {
    return { kind: 'list' };
  }
  const prefix = `${CUSTOMERS_HASH}/`;
  if (!hash.startsWith(prefix)) return null;
  const raw = hash.slice(prefix.length).split('?')[0] ?? '';
  if (!raw) return { kind: 'list' };
  try {
    return { kind: 'details', id: decodeURIComponent(raw).toLowerCase() };
  } catch {
    return { kind: 'details', id: raw.toLowerCase() };
  }
}
