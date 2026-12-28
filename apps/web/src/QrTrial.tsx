import {
  CameraError,
  createCollector,
  openCamera,
  readRequest,
  requestCodes,
  type Camera,
  type CameraErrorCode,
} from '@flicker/station/qr';
import { AppShell, Button, ErrorState, Loading, QrDisplay } from '@flicker/ui';
import { useEffect, useRef, useState } from 'react';

// For trying QR codes on real phones, with made-up data and without signing in. One phone shows,
// the other scans and says how long it took. Not part of the product.

const KIND = 'gallery.trial';
const SIZES = [
  { name: 'Small', bytes: 100 },
  { name: 'Medium', bytes: 1000 },
  { name: 'Large', bytes: 2700 },
];
const SHOW_MS = 600;

/** Random, so that it does not shrink when it is packed. */
const madeUp = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => (b % 36).toString(36)).join('');

function Show({ bytes }: { bytes: number }) {
  const [codes, setCodes] = useState<readonly string[]>([]);
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    let shown = true;
    void requestCodes({ id: crypto.randomUUID(), kind: KIND, body: madeUp(bytes) }).then(
      (made) => shown && setCodes(made),
    );
    return () => void (shown = false);
  }, [bytes]);
  useEffect(() => {
    if (paused || codes.length < 2) return undefined;
    const timer = setInterval(() => setAt((n) => (n + 1) % codes.length), SHOW_MS);
    return () => clearInterval(timer);
  }, [codes, paused]);

  const code = codes[at];
  if (code === undefined) return <Loading rows={1} />;
  return (
    <div className="flex flex-col gap-4">
      <QrDisplay
        value={code}
        label="Made-up record"
        {...(codes.length > 1 ? { part: { at: at + 1, of: codes.length } } : {})}
      />
      {codes.length > 1 && (
        <Button look="secondary" onClick={() => setPaused(!paused)}>
          {paused ? 'Show in turn' : 'Stop on this code'}
        </Button>
      )}
    </div>
  );
}

const PROBLEMS: Record<CameraErrorCode, string> = {
  BLOCKED: 'Allow the camera for this page in the browser settings, then try again.',
  NO_CAMERA: 'This device has no camera.',
  BUSY: 'Close other apps that use the camera, then try again.',
  UNSUPPORTED: 'Open this page in Chrome or Safari.',
};

function Scan() {
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<Camera>();
  const [torch, setTorch] = useState(false);
  const [progress, setProgress] = useState('Point the camera at the code');
  const [results, setResults] = useState<readonly string[]>([]);
  const [problem, setProblem] = useState<CameraErrorCode>();
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (video.current === null) return undefined;
    const ending = new AbortController();
    const add = createCollector();
    let startedAt: number | undefined;
    let done = '';
    const onText = async (text: string) => {
      // The code that was read last stays in view for a while.
      const set = text.split(':')[1] ?? '';
      if (set === done) return;
      startedAt ??= performance.now();
      const step = await add(text);
      if (step.state === 'part') setProgress(`${step.have.length} of ${step.of} scanned`);
      if (step.state === 'other') setProgress('This is another kind of code');
      if (step.state === 'broken') setProgress('Not complete. Scan again.');
      if (step.state !== 'done') return;
      const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
      const right = readRequest(step.scanned.bytes)?.kind === KIND;
      startedAt = undefined;
      done = set;
      setProgress('Done. Show the next one.');
      const line = `${right ? 'Correct' : 'Wrong'}, ${step.scanned.bytes.length} bytes in ${seconds} s`;
      setResults((before) => [line, ...before].slice(0, 10));
    };
    const fail = (err: unknown) => {
      if (!ending.signal.aborted) setProblem(err instanceof CameraError ? err.code : 'BUSY');
    };
    openCamera({
      video: video.current,
      onText,
      onLost: () => fail(undefined),
      signal: ending.signal,
    }).then((opened) => !ending.signal.aborted && setCamera(opened), fail);
    return () => ending.abort();
  }, [tries]);

  if (problem !== undefined) {
    const again = () => {
      setProblem(undefined);
      setCamera(undefined);
      setTries(tries + 1);
    };
    return (
      <ErrorState
        title="The camera does not work"
        action={<Button onClick={again}>Try again</Button>}
      >
        {PROBLEMS[problem]}
      </ErrorState>
    );
  }
  const { setTorch: switchTorch } = camera ?? {};
  return (
    <div className="flex flex-col gap-4">
      <video
        ref={video}
        playsInline
        muted
        aria-label="Camera"
        className="aspect-square w-full rounded-md bg-black object-cover"
      />
      <p role="status" className="text-center text-label-lg">
        {progress}
      </p>
      {switchTorch && (
        <Button
          look="secondary"
          aria-pressed={torch}
          onClick={() =>
            void switchTorch(!torch).then(
              () => setTorch(!torch),
              () => undefined,
            )
          }
        >
          Torch
        </Button>
      )}
      {camera && (
        <p className="text-caption text-on-surface-variant">
          {camera.reader === 'browser' ? 'Read by the browser' : 'Read by our own code'}
        </p>
      )}
      <ul aria-label="Results" className="flex flex-col gap-1">
        {results.map((line, n) => (
          <li key={results.length - n}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

export default function QrTrial() {
  const [mode, setMode] = useState<number | 'scan'>();
  return (
    <AppShell title="QR trial" subtitle="Made-up data">
      <div className="mx-auto flex max-w-sm flex-col gap-4">
        {mode === undefined && (
          <>
            {SIZES.map(({ name, bytes }) => (
              <Button key={name} look="secondary" onClick={() => setMode(bytes)}>
                Show {name.toLowerCase()} record
              </Button>
            ))}
            <Button onClick={() => setMode('scan')}>Scan codes</Button>
          </>
        )}
        {mode === 'scan' && <Scan />}
        {typeof mode === 'number' && <Show bytes={mode} />}
        {mode !== undefined && (
          <Button look="quiet" onClick={() => setMode(undefined)}>
            Back
          </Button>
        )}
      </div>
    </AppShell>
  );
}
