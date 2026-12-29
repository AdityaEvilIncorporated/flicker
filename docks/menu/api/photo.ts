/** The most a photo may weigh. It also fits the server's limit for one request. */
export const MAX_PHOTO_BYTES = 60 * 1024;
const MAX_SIDE = 1600;
/** One restaurant's photos together: about 400 at the size phones send. */
export const MAX_PHOTOS_BYTES = 20 * 1024 * 1024;

const START = 0xd8;
const END = 0xd9;
const SCAN = 0xda;
const isRestart = (marker: number) => marker >= 0xd0 && marker <= 0xd7;
/** The frame header, which holds the size. C4, C8 and CC are something else. */
const isFrame = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
/** What a picture needs, with its colour profile (E2). Not where it was taken, or comments. */
const isKept = (marker: number) => {
  const isAppData = marker >= 0xe0 && marker <= 0xef;
  return marker !== 0xfe && (!isAppData || marker === 0xe0 || marker === 0xe2 || marker === 0xee);
};

/**
 * Checks by content that this is one JPEG picture of a sensible size, and copies only the picture:
 * no location, no comments and nothing hidden after its end. Undefined if it is not.
 */
export function cleanJpeg(input: Uint8Array): Buffer | undefined {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length > MAX_PHOTO_BYTES || bytes[0] !== 0xff || bytes[1] !== START) return undefined;
  const kept: Buffer[] = [bytes.subarray(0, 2)];
  let sized = false;
  let scanned = false;
  let at = 2;
  while (at + 1 < bytes.length) {
    const marker = bytes[at + 1];
    if (bytes[at] !== 0xff || marker === undefined) return undefined;
    // Any number of FF bytes may come before a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === END) {
      if (!sized || !scanned) return undefined;
      kept.push(bytes.subarray(at, at + 2));
      return Buffer.concat(kept);
    }
    if (marker < 0xc0 || marker === START || isRestart(marker) || at + 4 > bytes.length) {
      return undefined;
    }
    const length = bytes.readUInt16BE(at + 2);
    let next = at + 2 + length;
    if (length < 2 || next > bytes.length) return undefined;
    if (isFrame(marker)) {
      if (sized || length < 8) return undefined;
      const height = bytes.readUInt16BE(at + 5);
      const width = bytes.readUInt16BE(at + 7);
      if (height < 1 || width < 1 || height > MAX_SIDE || width > MAX_SIDE) return undefined;
      sized = true;
    }
    if (marker === SCAN) {
      if (!sized) return undefined;
      scanned = true;
      // Picture data runs to the next real marker: FF 00 is data, and restarts belong to it.
      while (next + 1 < bytes.length) {
        const after = bytes[next + 1] ?? 0;
        if (bytes[next] === 0xff && after !== 0 && !isRestart(after)) break;
        next += 1;
      }
    }
    if (isKept(marker)) kept.push(bytes.subarray(at, next));
    at = next;
  }
  return undefined;
}
