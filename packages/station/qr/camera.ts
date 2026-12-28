export type CameraErrorCode =
  /** The person or the browser said no. */
  | 'BLOCKED'
  | 'NO_CAMERA'
  /** Another app has it, or it stopped. */
  | 'BUSY'
  /** Not possible here, such as inside another app's browser. */
  | 'UNSUPPORTED';
export class CameraError extends Error {
  readonly code: CameraErrorCode;
  constructor(code: CameraErrorCode) {
    super(code);
    this.name = 'CameraError';
    this.code = code;
  }
}

export interface CameraOptions {
  /** Shows the picture. Give it `playsInline` and `muted`. */
  readonly video: HTMLVideoElement;
  /** Every text seen, also the same one many times. The next picture is read once this is done. */
  readonly onText: (text: string) => void | Promise<void>;
  /** The camera was taken away while in use, such as by a phone call. */
  readonly onLost?: () => void;
  /** Turns the camera off, also when it is still starting. */
  readonly signal: AbortSignal;
}
export interface Camera {
  /** Whether the browser reads the codes or our own slower code. */
  readonly reader: 'browser' | 'own';
  /** Undefined when this camera has no torch, or the browser cannot switch it. */
  readonly setTorch?: (on: boolean) => Promise<void>;
}

/** Not in TypeScript's own types. Chrome on Android has it, Safari does not. */
interface NativeDetector {
  detect(source: HTMLVideoElement): Promise<readonly { readonly rawValue: string }[]>;
}
interface NativeDetectorClass {
  new (options: { formats: string[] }): NativeDetector;
  getSupportedFormats(): Promise<readonly string[]>;
}
type Read = (video: HTMLVideoElement) => Promise<readonly string[]>;

const PAUSE_MS = 80;
/** Enough for our largest code, and quick to go through on a slow phone. */
const PICTURE_SIZE = 640;

async function nativeReader(): Promise<Read | undefined> {
  const Detector = (globalThis as { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector;
  if (Detector === undefined) return undefined;
  try {
    if (!(await Detector.getSupportedFormats()).includes('qr_code')) return undefined;
    const detector = new Detector({ formats: ['qr_code'] });
    return async (video) => (await detector.detect(video)).map((c) => c.rawValue);
  } catch {
    return undefined;
  }
}

/** The middle square of the picture, read by our own code. */
async function ownReader(): Promise<Read> {
  const { decodeQR } = await import('qr/decode.js');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (context === null) throw new CameraError('UNSUPPORTED');
  return async (video) => {
    const { videoWidth, videoHeight } = video;
    const side = Math.min(videoWidth, videoHeight);
    const size = Math.min(side, PICTURE_SIZE);
    if (size === 0) return [];
    if (canvas.width !== size) canvas.width = canvas.height = size;
    const left = (videoWidth - side) / 2;
    const top = (videoHeight - side) / 2;
    context.drawImage(video, left, top, side, side, 0, 0, size, size);
    try {
      return [decodeQR(context.getImageData(0, 0, size, size))];
    } catch {
      // No code in this picture.
      return [];
    }
  };
}

async function openStream(): Promise<MediaStream> {
  // Missing on pages without https and in some browsers inside other apps.
  if (globalThis.navigator?.mediaDevices?.getUserMedia === undefined) {
    throw new CameraError('UNSUPPORTED');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') throw new CameraError('BLOCKED');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      throw new CameraError('NO_CAMERA');
    }
    throw new CameraError('BUSY');
  }
}

/** Starts the camera and reads codes until `signal` ends it. Fails with a `CameraError`. */
export async function openCamera(options: CameraOptions): Promise<Camera> {
  const { video, onText, onLost, signal } = options;
  const stream = await openStream();
  const stop = () => {
    for (const track of stream.getTracks()) track.stop();
    if (video.srcObject === stream) video.srcObject = null;
  };
  // The person may have left the screen while the browser was still asking.
  if (signal.aborted) {
    stop();
    return { reader: 'own' };
  }
  signal.addEventListener('abort', stop, { once: true });
  const loadOwnReader = () =>
    ownReader().catch((err: unknown) => {
      stop();
      throw err;
    });

  const [track] = stream.getVideoTracks();
  track?.addEventListener('ended', () => {
    if (!signal.aborted) onLost?.();
  });
  video.srcObject = stream;
  // Refused when the screen closes at this moment, or on battery saver. The picture then starts
  // with the next touch.
  await video.play().catch(() => undefined);

  const native = await nativeReader();
  let read = native ?? (await loadOwnReader());
  let mayFail = native !== undefined;
  const loop = async () => {
    while (!signal.aborted) {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        let texts: readonly string[] = [];
        try {
          texts = await read(video);
        } catch (err) {
          if (!mayFail) throw err;
          // Some phones say they can read codes and then cannot.
          mayFail = false;
          read = await loadOwnReader();
        }
        // All of them: a payment sticker may be in the same picture.
        for (const text of texts) {
          if (text !== '' && !signal.aborted) await onText(text);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    }
  };
  void loop().catch((err: unknown) => {
    globalThis.reportError?.(err);
    if (signal.aborted) return;
    stop();
    onLost?.();
  });

  const abilities = track?.getCapabilities?.() as { torch?: boolean } | undefined;
  const reader = native !== undefined ? 'browser' : 'own';
  if (track === undefined || abilities?.torch !== true) return { reader };
  return {
    reader,
    setTorch: (on) =>
      track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }),
  };
}
