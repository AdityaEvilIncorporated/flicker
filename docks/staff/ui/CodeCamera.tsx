import { CameraError, openCamera, type CameraErrorCode } from '@flicker/station/qr';
import { useEffect, useRef, useState } from 'react';
import { Problem } from './common';
import { codeIn } from './scanned';

const PROBLEMS: Record<CameraErrorCode, string> = {
  BLOCKED: 'The camera is blocked. Allow it in the browser’s settings for this site.',
  NO_CAMERA: 'This device has no camera. Check in with your PIN at the counter instead.',
  BUSY: 'Close other apps that use the camera, then try again.',
  UNSUPPORTED: 'This browser cannot use the camera. Check in with your PIN at the counter instead.',
};

/** Reads the code on the counter. Any other code is told apart and not taken. */
export function CodeCamera({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string>();
  const [other, setOther] = useState(false);
  const now = useRef(onCode);
  useEffect(() => {
    now.current = onCode;
  });
  useEffect(() => {
    if (video.current === null) return undefined;
    const ending = new AbortController();
    const fail = (error: unknown) => {
      if (ending.signal.aborted) return;
      setProblem(PROBLEMS[error instanceof CameraError ? error.code : 'BUSY']);
    };
    openCamera({
      video: video.current,
      onText: (text) => {
        if (ending.signal.aborted) return;
        const code = codeIn(text);
        if (code === undefined) return setOther(true);
        ending.abort();
        now.current(code);
      },
      onLost: () => fail(undefined),
      signal: ending.signal,
    }).catch(fail);
    return () => ending.abort();
  }, []);
  if (problem !== undefined) return <Problem text={problem} />;
  return (
    <>
      <video
        ref={video}
        playsInline
        muted
        aria-label="Camera"
        className="aspect-square w-full rounded bg-black object-cover"
      />
      <p role="status" className="text-center">
        {other ? 'That is another kind of code.' : 'Point the camera at the code on the counter'}
      </p>
    </>
  );
}
