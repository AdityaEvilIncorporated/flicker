import { CameraError, openCamera, type CameraErrorCode } from '@flicker/station/qr';
import { useEffect, useRef, useState } from 'react';
import { Problem } from './parts';

const PROBLEMS: Record<CameraErrorCode, string> = {
  BLOCKED: 'The camera is blocked. Allow it in the browser’s settings for this site.',
  NO_CAMERA: 'This device has no camera. Search by phone number instead.',
  BUSY: 'Close other apps that use the camera, then try again.',
  UNSUPPORTED: 'This browser cannot use the camera. Search by phone number instead.',
};

/** Reads codes until `read` takes one. `read` answers undefined for a code that is not ours. */
export function CodeCamera<T>({
  read,
  onRead,
}: {
  read: (text: string) => T | undefined;
  onRead: (value: T) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string>();
  const [other, setOther] = useState(false);
  const now = useRef({ read, onRead });
  useEffect(() => {
    now.current = { read, onRead };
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
        const value = now.current.read(text);
        if (value === undefined) return setOther(true);
        ending.abort();
        now.current.onRead(value);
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
        className="aspect-square w-full rounded-md bg-black object-cover"
      />
      <p role="status" className="text-center">
        {other ? 'That is another kind of code.' : 'Point the camera at the guest’s code'}
      </p>
    </>
  );
}
