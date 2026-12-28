// Everything kept in the browser is sealed with the restaurant's key. The browser holds that key
// only while the device belongs to the restaurant, and never lets a page read it out.

export interface Sealed {
  readonly keyId: string;
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly data: ArrayBuffer;
}
export type StoreKeys = Readonly<Record<string, CryptoKey>>;

const utf8 = new TextEncoder();
const text = new TextDecoder();

async function sha256(value: string | Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const bytes = typeof value === 'string' ? utf8.encode(value) : value;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

export async function importStoreKey(encoded: string): Promise<{ keyId: string; key: CryptoKey }> {
  const raw = atob(encoded.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = Uint8Array.from(raw, (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const id = (await sha256(bytes)).slice(0, 8);
  return { keyId: Array.from(id, (b) => b.toString(16).padStart(2, '0')).join(''), key };
}

/** `place` says where the value is kept, so that it cannot be moved to another row unnoticed. */
export async function seal(
  key: CryptoKey,
  keyId: string,
  place: string,
  value: unknown,
): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8.encode(place) },
    key,
    utf8.encode(JSON.stringify(value)),
  );
  return { keyId, iv, data };
}

/** Undefined when this browser no longer holds the key. */
export async function unseal<T>(
  keys: StoreKeys,
  place: string,
  { keyId, iv, data }: Sealed,
): Promise<T | undefined> {
  const key = keys[keyId];
  if (key === undefined) return undefined;
  try {
    const bytes = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: utf8.encode(place) },
      key,
      data,
    );
    return JSON.parse(text.decode(bytes)) as T;
  } catch {
    return undefined;
  }
}

/**
 * What the device keeps to check a PIN: one of 256 values, on purpose. About 39 of the 10,000 PINs
 * share each value, so whoever copies this browser's files still does not know the PIN, and the
 * server locks after five tries. The price is that a wrong PIN passes once in 256 tries, only
 * without the internet. It must depend on nothing that differs between devices or sign-ins:
 * two different values for one PIN would together give it away.
 */
export async function pinCheck(tenantId: string, staffId: string, pin: string): Promise<number> {
  return (await sha256(`flicker/offline-pin/v1:${tenantId}:${staffId}:${pin}`))[0] ?? 0;
}
