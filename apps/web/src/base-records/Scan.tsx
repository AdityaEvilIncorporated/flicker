import {
  CameraError,
  createCollector,
  createQr,
  openCamera,
  type CameraErrorCode,
  type Camera,
  type Preview,
  type Qr,
  type Scanned,
} from '@flicker/station/qr';
import { Button, ErrorState } from '@flicker/ui';
import { Camera as CameraIcon, CircleCheck, Flashlight } from 'lucide-react';
import { callServer, isNoAnswer } from '@flicker/dock-sdk/ui';
import { useEffect, useRef, useState } from 'react';
import { Failure } from '../base/parts';
import { offline } from '../offline/client';
import { Check, codeError } from './Check';
import { Busy, NotADevice, useLocalRecords, useRecordKinds } from './parts';

const PROBLEMS: Record<CameraErrorCode, string> = {
  BLOCKED:
    'The camera is blocked for this app. Open the browser’s settings for this site, set Camera to Allow, then try again.',
  NO_CAMERA: 'This device has no camera.',
  BUSY: 'Close other apps that use the camera, then try again.',
  UNSUPPORTED: 'This browser cannot use the camera. Open the app in Chrome or Safari.',
};

/** Whether the browser will show its own question. Some browsers will not say. */
async function cameraAllowed(): Promise<'yes' | 'no' | 'ask'> {
  try {
    const { state } = await navigator.permissions.query({ name: 'camera' as PermissionName });
    return state === 'granted' ? 'yes' : state === 'denied' ? 'no' : 'ask';
  } catch {
    return 'ask';
  }
}

function Viewfinder({
  onScanned,
  onProblem,
}: {
  onScanned: (scanned: Scanned) => void;
  onProblem: (code: CameraErrorCode) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<Camera>();
  const [torch, setTorch] = useState(false);
  const [progress, setProgress] = useState('Point the camera at the code');
  const [notice, setNotice] = useState<string>();
  const done = useRef(onScanned);
  const failed = useRef(onProblem);
  useEffect(() => {
    done.current = onScanned;
    failed.current = onProblem;
  });

  useEffect(() => {
    if (video.current === null) return undefined;
    const ending = new AbortController();
    const collector = createCollector();
    const onText = async (text: string) => {
      const step = await collector(text);
      // A payment sticker beside the code must not hide how far the scan has got.
      if (step.state === 'other') return setNotice('That is another kind of code.');
      setNotice(undefined);
      if (step.state === 'part') setProgress(`${step.have.length} of ${step.of} scanned`);
      if (step.state === 'broken') setProgress('Not complete. Keep pointing at the codes.');
      if (step.state === 'done') {
        ending.abort();
        done.current(step.scanned);
      }
    };
    const fail = (error: unknown) => {
      if (!ending.signal.aborted) {
        failed.current(error instanceof CameraError ? error.code : 'BUSY');
      }
    };
    openCamera({
      video: video.current,
      onText,
      onLost: () => fail(undefined),
      signal: ending.signal,
    }).then((opened) => !ending.signal.aborted && setCamera(opened), fail);
    return () => ending.abort();
  }, []);

  const { setTorch: switchTorch } = camera ?? {};
  return (
    <>
      <video
        ref={video}
        playsInline
        muted
        aria-label="Camera"
        className="aspect-square w-full rounded-md bg-black object-cover"
      />
      <p role="status" className="text-center text-title">
        {progress}
      </p>
      {notice && (
        <p role="status" className="text-center text-on-surface-variant">
          {notice}
        </p>
      )}
      {switchTorch && (
        <Button
          look="secondary"
          aria-pressed={torch}
          icon={<Flashlight aria-hidden className="size-5" />}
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
    </>
  );
}

/** How long the server has before what this device kept will do. */
const PATIENCE_MS = 4_000;

/** For a diner's code: the server's answer, or the one that this person's screens kept. */
async function readHere<A>(path: string): Promise<A | undefined> {
  const person = await offline.person();
  if (!person) return undefined;
  const { staffId } = person;
  const askedAt = Date.now();
  try {
    const answer = await callServer<A>(path, { quiet: true, timeoutMs: PATIENCE_MS });
    await offline.saveView(staffId, path, answer, askedAt).catch(() => undefined);
    return answer;
  } catch (error) {
    if (!isNoAnswer(error)) throw error;
    return (await offline.readView<A>(staffId, path))?.value;
  }
}

type Step =
  | { readonly at: 'checking' | 'ask' | 'camera' }
  | { readonly at: 'problem'; readonly code: CameraErrorCode }
  | { readonly at: 'read'; readonly preview: Preview; readonly qr: Qr }
  | { readonly at: 'refused'; readonly text: string }
  /** `added` is undefined when the person turned it down. */
  | { readonly at: 'done'; readonly added: number | undefined };

export default function Scan() {
  const kinds = useRecordKinds();
  const { records } = useLocalRecords();
  const [step, setStep] = useState<Step>({ at: 'checking' });

  useEffect(() => {
    void cameraAllowed().then((allowed) =>
      setStep(
        allowed === 'yes'
          ? { at: 'camera' }
          : allowed === 'no'
            ? { at: 'problem', code: 'BLOCKED' }
            : { at: 'ask' },
      ),
    );
  }, []);

  if (kinds === undefined || records === undefined || step.at === 'checking') return <Busy />;
  if (records === null) return <NotADevice />;

  const scan = () => setStep({ at: 'camera' });
  const read = async (scanned: Scanned) => {
    const qr = createQr({ offline, kinds: kinds.kinds, requests: kinds.requests, read: readHere });
    try {
      setStep({ at: 'read', qr, preview: await qr.read(scanned) });
    } catch (error) {
      setStep({ at: 'refused', text: codeError(error) });
    }
  };

  switch (step.at) {
    case 'ask':
      return (
        <div className="mx-auto flex max-w-sm flex-col items-center gap-3 text-center">
          <span
            aria-hidden
            className="grid size-16 place-items-center rounded-full bg-primary-container text-on-primary-container"
          >
            <CameraIcon className="size-7" />
          </span>
          <h2 className="text-heading">Allow the camera to scan</h2>
          <p className="text-on-surface-variant">
            The camera is used only to read codes. Nothing is recorded or sent. Your browser asks
            next: choose Allow.
          </p>
          <Button block onClick={scan}>
            Allow camera
          </Button>
        </div>
      );
    case 'camera':
      return (
        <Viewfinder
          onScanned={(scanned) => void read(scanned)}
          onProblem={(code) => setStep({ at: 'problem', code })}
        />
      );
    case 'problem':
      return (
        <ErrorState
          title="The camera does not work"
          action={<Button onClick={scan}>Try again</Button>}
        >
          {PROBLEMS[step.code]}
        </ErrorState>
      );
    case 'refused':
      return (
        <>
          <Failure>{step.text}</Failure>
          <Button block onClick={scan}>
            Scan again
          </Button>
        </>
      );
    case 'read':
      return (
        <Check
          qr={step.qr}
          preview={step.preview}
          onDone={(added) => setStep({ at: 'done', added })}
        />
      );
    case 'done':
      return (
        <div className="mx-auto flex max-w-sm flex-col items-center gap-3 text-center">
          <CircleCheck aria-hidden className="size-12 text-primary" />
          <div role="status">
            <h2 className="text-heading">
              {step.added === undefined
                ? 'Nothing was added'
                : step.added === 0
                  ? 'Already on this device'
                  : `Added ${step.added === 1 ? '1 record' : `${step.added} records`}`}
            </h2>
          </div>
          <Button block onClick={scan}>
            Scan another
          </Button>
          <Button look="secondary" block onClick={() => window.location.assign('#/records')}>
            See records
          </Button>
        </div>
      );
  }
}
