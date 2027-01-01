import { classifyError, type SafeLogger } from '@flicker/station';
import type { WhatsAppDesk } from './desk';

const EVERY_MS = 60_000;

export interface WhatsAppJob {
  start(): void;
  /** One look at our number, and at every restaurant that may send. */
  runOnce(): Promise<void>;
  stop(): Promise<void>;
}

/** Sends what is due, one restaurant after the other. If it stops, it goes on where it was. */
export function createWhatsAppJob({
  desk,
  logger,
  everyMs = EVERY_MS,
}: {
  readonly desk: Pick<WhatsAppDesk, 'check' | 'whoMaySend' | 'work'>;
  readonly logger: SafeLogger;
  readonly everyMs?: number;
}): WhatsAppJob {
  let stopping = false;
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Promise<void> | undefined;
  const failed = (err: unknown) =>
    logger.error('whatsapp.look_failed', { errorCode: classifyError(err).code });

  async function look(): Promise<void> {
    try {
      await desk.check();
      for (const tenantId of await desk.whoMaySend()) {
        if (stopping) return;
        await desk.work(tenantId, () => !stopping).catch(failed);
      }
    } catch (err) {
      failed(err);
    }
  }
  const runOnce = () =>
    (current ??= look().finally(() => {
      current = undefined;
    }));
  function schedule(): void {
    if (stopping) return;
    timer = setTimeout(() => void runOnce().finally(schedule), everyMs);
    timer.unref();
  }

  return {
    start() {
      if (started) return;
      started = true;
      void runOnce().finally(schedule);
    },
    runOnce,
    async stop() {
      stopping = true;
      clearTimeout(timer);
      await current;
    },
  };
}
