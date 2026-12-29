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
const hexByte = (byte: number) => byte.toString(16).padStart(2, '0');

async function sha256(value: string | Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const bytes = typeof value === 'string' ? utf8.encode(value) : value;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

export async function importStoreKey(encoded: string): Promise<{ keyId: string; key: CryptoKey }> {
  const raw = atob(encoded.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = Uint8Array.from(raw, (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const id = (await sha256(bytes)).slice(0, 8);
  return { keyId: Array.from(id, hexByte).join(''), key };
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

/** Every sealing has its own random iv, so this also tells two sealings of one value apart. */
export const isSameSeal = (a: Sealed, b: Sealed) =>
  a.keyId === b.keyId && a.iv.length === b.iv.length && a.iv.every((byte, n) => byte === b.iv[n]);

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
 * share each value, so whoever only copies this browser's files is left with about 39 PINs, not
 * one. Someone who also has the device can try those on the server, which locks for longer after
 * every five tries but never for good: that takes them a few hours, about 5.5 at most. The price is
 * that a wrong PIN passes once in 256 tries, only when the server does not answer. The value must
 * depend on nothing that differs between devices or sign-ins: two different values for one PIN
 * would together give it away.
 */
export async function pinCheck(tenantId: string, staffId: string, pin: string): Promise<number> {
  return (await sha256(`flicker/offline-pin/v1:${tenantId}:${staffId}:${pin}`))[0] ?? 0;
}

const IV_BYTES = 12;
const KEY_ID_BYTES = 8;

/** Like `seal`, as one row of bytes that another device of the restaurant can open. */
export async function sealBytes(
  key: CryptoKey,
  keyId: string,
  use: string,
  bytes: Uint8Array,
): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8.encode(use) },
    key,
    Uint8Array.from(bytes),
  );
  const out = new Uint8Array(KEY_ID_BYTES + IV_BYTES + data.byteLength);
  out.set(Uint8Array.from(keyId.match(/../g) ?? [], (hex) => parseInt(hex, 16)));
  out.set(iv, KEY_ID_BYTES);
  out.set(new Uint8Array(data), KEY_ID_BYTES + IV_BYTES);
  return out;
}

/** Undefined when it was not sealed for this use with a key that this browser holds. */
export async function openBytes(
  keys: StoreKeys,
  use: string,
  sealed: Uint8Array,
): Promise<Uint8Array | undefined> {
  const bytes = Uint8Array.from(sealed);
  const keyId = Array.from(bytes.subarray(0, KEY_ID_BYTES), hexByte).join('');
  const key = keys[keyId];
  if (key === undefined) return undefined;
  const iv = bytes.slice(KEY_ID_BYTES, KEY_ID_BYTES + IV_BYTES);
  try {
    const opened = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: utf8.encode(use) },
      key,
      bytes.slice(KEY_ID_BYTES + IV_BYTES),
    );
    return new Uint8Array(opened);
  } catch {
    return undefined;
  }
}
