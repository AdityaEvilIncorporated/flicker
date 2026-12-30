import { classifyError, type SafeLogger } from '@flicker/station';
import type { PayDesk } from './service';

const EVERY_MS = 60_000;

export interface PayJob {
  start(): void;
  /** One look at every restaurant that has something to do. */
  runOnce(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Charges what was announced, asks what became of open payments, and sends refunds. If it stops,
 * nothing is charged, and nothing is lost: it goes on where it was.
 */
export function createPayJob(options: {
  readonly desk: Pick<PayDesk, 'whoHasWork' | 'work'>;
  readonly logger: SafeLogger;
  readonly everyMs?: number;
}): PayJob {
  const { desk, logger, everyMs = EVERY_MS } = options;
  let stopping = false;
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Promise<void> | undefined;

  async function look(): Promise<void> {
    try {
      for (const tenantId of await desk.whoHasWork()) {
        if (stopping) return;
        try {
          await desk.work(tenantId);
        } catch (err) {
          logger.error('pay.look_failed', { errorCode: classifyError(err).code });
        }
      }
    } catch (err) {
      logger.error('pay.look_failed', { errorCode: classifyError(err).code });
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
