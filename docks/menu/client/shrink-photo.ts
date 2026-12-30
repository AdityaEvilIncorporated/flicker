/** The same limit as the server's. */
const MAX_BYTES = 60 * 1024;
/** Longest side in pixels, and how much detail to keep: the first pair that fits is used. */
const TRIES = [
  [800, 0.8],
  [800, 0.65],
  [640, 0.65],
  [640, 0.5],
  [480, 0.5],
  [320, 0.4],
] as const;

/**
 * Makes a phone photo small enough to send: a JPEG of at most 60 KB. Drawing it again also leaves
 * out where it was taken. Rejects if the browser cannot open the file as a picture.
 */
export async function shrinkPhoto(file: Blob, longest = 800): Promise<Blob> {
  const picture = await createImageBitmap(file);
  try {
    for (const [side, quality] of TRIES) {
      const scale = Math.min(1, Math.min(side, longest) / Math.max(picture.width, picture.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(picture.width * scale));
      canvas.height = Math.max(1, Math.round(picture.height * scale));
      const brush = canvas.getContext('2d');
      if (brush === null) throw new Error('This browser cannot shrink photos');
      // JPEG has no see-through parts: without this they turn black.
      brush.fillStyle = '#fff';
      brush.fillRect(0, 0, canvas.width, canvas.height);
      brush.drawImage(picture, 0, 0, canvas.width, canvas.height);
      const small = await new Promise<Blob | null>((done) => {
        canvas.toBlob(done, 'image/jpeg', quality);
      });
      if (small?.type === 'image/jpeg' && small.size <= MAX_BYTES) return small;
    }
  } finally {
    picture.close();
  }
  throw new Error('The photo could not be made small enough');
}
