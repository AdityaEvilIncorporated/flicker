import { openDatabase } from '@flicker/db';
import { createLogger, parseAllowedOriginsEnv } from '@flicker/station';
import { serve } from '@hono/node-server';
import { createApp } from './app';

const logger = createLogger();

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`Missing ${name}`);
  }
  return value.trim();
}

function parsePort(raw: string | undefined): number {
  const value = raw === undefined || raw.trim().length === 0 ? 3000 : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error('Invalid PORT');
  }
  return value;
}

function main() {
  const controlUrl = requiredEnv('FLICKER_CONTROL_URL');
  const dataUrl = requiredEnv('FLICKER_DATA_URL');
  const allowedOrigins = parseAllowedOriginsEnv(requiredEnv('FLICKER_ALLOWED_ORIGINS'));
  const port = parsePort(process.env['PORT']);

  const control = openDatabase(controlUrl);
  const data = openDatabase(dataUrl);
  const app = createApp({
    databases: { control, data },
    allowedOrigins,
    logger,
  });

  // Local only: in production the tunnel reaches it on this machine.
  const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
    logger.info('server.started', { port });
  });

  if ('requestTimeout' in server) server.requestTimeout = 30_000;
  if ('headersTimeout' in server) server.headersTimeout = 10_000;
  if ('keepAliveTimeout' in server) server.keepAliveTimeout = 65_000;

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server.close(() => {
      void Promise.all([control.close(), data.close()])
        .catch(() => {
          logger.error('server.error');
        })
        .finally(() => {
          logger.info('server.stopped');
          process.exit(0);
        });
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

try {
  main();
} catch {
  // Never print env values or raw startup errors.
  logger.error('server.error');
  process.exit(1);
}
