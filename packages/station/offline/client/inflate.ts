import { Inflate } from 'fflate';

/** Stops as soon as the result is larger than anything we make. */
export function inflateWithin(bytes: Uint8Array, limit: number): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 0;
  let ended = false;
  const inflate = new Inflate((part, final) => {
    size += part.length;
    if (size > limit) throw new Error('Too large');
    parts.push(part);
    ended = final;
  });
  // In small steps, because one step may grow a thousandfold.
  for (let at = 0; at < bytes.length; at += 256) {
    inflate.push(bytes.subarray(at, at + 256), at + 256 >= bytes.length);
  }
  if (!ended) throw new Error('Incomplete');
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
