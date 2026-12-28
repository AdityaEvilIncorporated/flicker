import { openDatabase } from '@flicker/db';
import { createLogger, parseAllowedOriginsEnv } from '@flicker/station';
import { createAuthService, createBrevoEmailAdapter } from '@flicker/station/auth';
import { createStaffService } from '@flicker/station/staff';
import { serve } from '@hono/node-server';
import { createApp } from './app';

const logger = createLogger();
const SHUTDOWN_TIMEOUT_MS = 10_000;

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
  const allowLoopbackHttp = process.env['NODE_ENV'] !== 'production';
  const controlUrl = requiredEnv('FLICKER_CONTROL_URL');
  const dataUrl = requiredEnv('FLICKER_DATA_URL');
  const authUrl = requiredEnv('FLICKER_AUTH_URL');
  const authBaseUrl = requiredEnv('FLICKER_AUTH_BASE_URL');
  const authSigningValue = requiredEnv('FLICKER_AUTH_SECRET');
  const brevoKey = requiredEnv('BREVO_API_KEY');
  const brevoSenderEmail = requiredEnv('BREVO_SENDER_EMAIL');
  const brevoSenderName = process.env['BREVO_SENDER_NAME']?.trim() || 'Flicker';

  const allowedOrigins = parseAllowedOriginsEnv(requiredEnv('FLICKER_ALLOWED_ORIGINS'), {
    allowLoopbackHttp,
  });
  if (allowedOrigins.length === 0) {
    throw new Error('Missing FLICKER_ALLOWED_ORIGINS');
  }
  const port = parsePort(process.env['PORT']);

  const control = openDatabase(controlUrl);
  const data = openDatabase(dataUrl);
  const emailAdapter = createBrevoEmailAdapter({
    apiKey: brevoKey,
    senderEmail: brevoSenderEmail,
    senderName: brevoSenderName,
  });
  const auth = createAuthService({
    authDatabaseUrl: authUrl,
    secret: authSigningValue,
    baseUrl: authBaseUrl,
    trustedOrigins: allowedOrigins,
    allowLoopbackHttp,
    emailAdapter,
    logger,
  });
  const databases = { control, data };
  const staff = createStaffService({ databases, auth, secret: authSigningValue });
  const app = createApp({
    databases,
    auth,
    staff,
    allowedOrigins,
    allowLoopbackHttp,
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
  const closeDatabases = async () => {
    const results = await Promise.allSettled([auth.close(), control.close(), data.close()]);
    return results.every((r) => r.status === 'fulfilled');
  };

  server.on('error', () => {
    if (closing) return;
    closing = true;
    logger.error('server.error');
    void closeDatabases().finally(() => process.exit(1));
  });

  const shutdown = () => {
    if (closing) return;
    closing = true;
    const forceTimer = setTimeout(() => {
      if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      void closeDatabases().finally(() => {
        logger.error('server.error');
        process.exit(1);
      });
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    server.close(() => {
      clearTimeout(forceTimer);
      void closeDatabases().then((allClean) => {
        if (!allClean) {
          logger.error('server.error');
          process.exit(1);
          return;
        }
        logger.info('server.stopped');
        process.exit(0);
      });
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

process.on('unhandledRejection', () => {
  logger.error('server.error');
  process.exit(1);
});

process.on('uncaughtException', () => {
  logger.error('server.error');
  process.exit(1);
});

try {
  main();
} catch {
  // Never print env values or raw startup errors.
  logger.error('server.error');
  process.exit(1);
}
