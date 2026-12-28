// RFC 9285. QR codes store these 45 characters in little more space than raw bytes, and every
// scanner hands them back unchanged, which is not true of raw bytes.
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

export function toBase45(bytes: Uint8Array): string {
  let out = '';
  for (let at = 0; at < bytes.length; at += 2) {
    const pair = at + 1 < bytes.length;
    let n = pair ? (bytes[at] ?? 0) * 256 + (bytes[at + 1] ?? 0) : (bytes[at] ?? 0);
    for (let i = 0; i < (pair ? 3 : 2); i++) {
      out += CHARS.charAt(n % 45);
      n = Math.floor(n / 45);
    }
  }
  return out;
}

/** Undefined when it is not base 45. */
export function fromBase45(text: string): Uint8Array | undefined {
  if (text.length % 3 === 1) return undefined;
  const out: number[] = [];
  for (let at = 0; at < text.length; at += 3) {
    const digits = Array.from(text.slice(at, at + 3), (char) => CHARS.indexOf(char));
    if (digits.includes(-1)) return undefined;
    const n = digits.reduceRight((sum, digit) => sum * 45 + digit, 0);
    if (n > (digits.length === 3 ? 0xffff : 0xff)) return undefined;
    if (digits.length === 3) out.push(n >> 8);
    out.push(n & 0xff);
  }
  return Uint8Array.from(out);
}
