import { Mark } from './drawings';
import { StillLoading, useWait } from './Loading';

/** The first moment of an app: the mark and the name. */
export function Opening({ name }: { name: string }) {
  const slow = useWait() === 'slow';
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-surface-bright p-4">
      <Mark className="size-20 text-primary" />
      <h1 className="text-headline">{name}</h1>
      <p role="status" className="sr-only">
        Loading
      </p>
      {slow && <StillLoading />}
    </main>
  );
}
