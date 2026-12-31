import {
  callServer,
  LiveProvider,
  ServerError,
  useServer,
  type PartProps,
} from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Sheet } from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import { MENU_NOTICE } from '../../menu-notice';
import { CallButton } from './CallButton';
import { CallSheet } from './CallSheet';
import { problemText, type Call } from './data';
import { useOpenCalls } from './use-calls';
import { openVisit, useVisitFeed } from './visit';

const PATIENCE_MS = 10_000;

/**
 * The visit that called, so that a page loaded again after WhatsApp still shows its call. A phone
 * may refuse storage; then the call shows once the button is tapped.
 */
const keyOf = (code: string) => `qr:called:${code}`;
function readCalled(code: string): string | undefined {
  try {
    return sessionStorage.getItem(keyOf(code)) ?? undefined;
  } catch {
    return undefined;
  }
}
function keepCalled(code: string, visitId: string | undefined) {
  try {
    if (visitId === undefined) sessionStorage.removeItem(keyOf(code));
    else sessionStorage.setItem(keyOf(code), visitId);
  } catch {
    // The page works without it.
  }
}

/** "Call waiter" on the menu of a table. Nothing is asked of the server before it is tapped. */
export default function CallPart({ context }: PartProps) {
  const code = context['code'] ?? '';
  return <Calls key={code} code={code} />;
}

function Calls({ code }: { code: string }) {
  const [visitId, setVisitId] = useState(() => readCalled(code));
  const [calling, setCalling] = useState(false);
  const [problem, setProblem] = useState<string>();

  const onEnded = useCallback(() => {
    keepCalled(code, undefined);
    setVisitId(undefined);
    setProblem('This visit has ended. Scan the code on your table again.');
  }, [code]);
  const close = () => setCalling(false);

  const start = async () => {
    setProblem(undefined);
    setCalling(true);
    try {
      const opened = await openVisit(code);
      keepCalled(code, opened);
      setVisitId(opened);
    } catch (error) {
      setProblem(
        error instanceof ServerError && error.status === 404
          ? 'This code does not work any more. Ask your waiter.'
          : problemText(error),
      );
    }
  };

  if (visitId !== undefined) {
    return (
      <VisitCalls
        key={visitId}
        visitId={visitId}
        calling={calling}
        onOpen={() => setCalling(true)}
        onClose={close}
        onEnded={onEnded}
      />
    );
  }
  return (
    <>
      <CallButton calls={[]} busy={calling && problem === undefined} onClick={() => void start()} />
      {calling && problem !== undefined && (
        <Problem text={problem} onClose={close} onAgain={() => void start()} />
      )}
    </>
  );
}

function Problem({
  text,
  onClose,
  onAgain,
}: {
  text: string;
  onClose: () => void;
  onAgain: () => void;
}) {
  return (
    <Sheet open onClose={onClose} title="Call your waiter">
      <ErrorState title="Nobody was called" action={<Button onClick={onAgain}>Try again</Button>}>
        {text}
      </ErrorState>
    </Sheet>
  );
}

interface VisitProps {
  readonly visitId: string;
  readonly calling: boolean;
  readonly onOpen: () => void;
  readonly onClose: () => void;
  readonly onEnded: () => void;
}

function VisitCalls(props: VisitProps) {
  const { feed, listening } = useVisitFeed(props.visitId, props.onEnded);
  if (!listening) return <CallButton calls={[]} busy={props.calling} onClick={props.onOpen} />;
  return (
    <LiveProvider value={feed}>
      <ShownCalls {...props} />
    </LiveProvider>
  );
}

function ShownCalls({ visitId, calling, onOpen, onClose, onEnded }: VisitProps) {
  const base = `/api/visits/${encodeURIComponent(visitId)}/docks/qr`;
  const { data, error, reload } = useServer<{ calls: readonly Call[] }>(`${base}/calls`, {
    live: { exceptIds: [MENU_NOTICE] },
  });
  const calls = useOpenCalls(data?.calls);
  const ended = error?.code === 'VISIT_ENDED';
  useEffect(() => {
    if (ended) onEnded();
  }, [ended, onEnded]);

  const change = async (path: string, method: 'POST', body?: unknown, recordId?: string) => {
    try {
      await callServer(`${base}${path}`, {
        method,
        quiet: true,
        timeoutMs: PATIENCE_MS,
        ...(body === undefined ? {} : { body }),
        ...(recordId === undefined ? {} : { recordId }),
      });
      return undefined;
    } catch (failed) {
      if (failed instanceof ServerError && failed.code === 'VISIT_ENDED') onEnded();
      return problemText(failed);
    } finally {
      reload({ background: true });
    }
  };

  return (
    <>
      <CallButton calls={calls} busy={calling && !data && !error} onClick={onOpen} />
      {calling && data && <CallSheet calls={calls} change={change} onClose={onClose} />}
      {calling && !data && error && (
        <Problem text={problemText(error)} onClose={onClose} onAgain={() => reload()} />
      )}
    </>
  );
}
