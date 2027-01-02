import { existsSync, readFileSync } from 'node:fs';
import { createLogger, parseAllowedOriginsEnv } from '@flicker/station';
import { createBrevoEmailAdapter } from '@flicker/station/auth';
import { docks, eventConsumers, syncKinds } from './docks';
import { createRazorpay } from './pay';
import { startApi } from './start';
import { createMeta } from './whatsapp';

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

async function main() {
  const allowLoopbackHttp = process.env['NODE_ENV'] !== 'production';
  const controlUrl = requiredEnv('FLICKER_CONTROL_URL');
  const dataUrl = requiredEnv('FLICKER_DATA_URL');
  const authUrl = requiredEnv('FLICKER_AUTH_URL');
  const adminUrl = requiredEnv('FLICKER_ADMIN_URL');
  const jobsUrl = requiredEnv('FLICKER_JOBS_URL');
  const jobsDataUrl = requiredEnv('FLICKER_JOBS_DATA_URL');
  const authBaseUrl = requiredEnv('FLICKER_AUTH_BASE_URL');
  const authSigningValue = requiredEnv('FLICKER_AUTH_SECRET');
  const brevoKey = requiredEnv('BREVO_API_KEY');
  const brevoSenderEmail = requiredEnv('BREVO_SENDER_EMAIL');
  // The name people see in every email. The real one is a setting, never in the code.
  const name = allowLoopbackHttp
    ? process.env['BREVO_SENDER_NAME']?.trim() || 'Flicker'
    : requiredEnv('BREVO_SENDER_NAME');

  const allowedOrigins = parseAllowedOriginsEnv(requiredEnv('FLICKER_ALLOWED_ORIGINS'), {
    allowLoopbackHttp,
  });
  if (allowedOrigins.length === 0) {
    throw new Error('Missing FLICKER_ALLOWED_ORIGINS');
  }
  const port = parsePort(process.env['PORT']);
  // Only the real server has backups. Elsewhere there is nothing to watch.
  const backupStatus = process.env['FLICKER_BACKUP_STATUS_DIR'];

  // A release has this file at its top (scripts/release/pack.mjs). Run from the code, there is none.
  const versionFile = new URL('../../../VERSION', import.meta.url);
  const version = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : undefined;

  // All three or none: without them restaurants pay as before.
  const payNames = ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'] as const;
  const pay = payNames.some((n) => process.env[n]?.trim())
    ? createRazorpay({
        keyId: requiredEnv(payNames[0]),
        keySecret: requiredEnv(payNames[1]),
        webhookSecret: requiredEnv(payNames[2]),
      })
    : undefined;

  // The real server never has this. Without it, it does not start with test keys.
  const allowTestKeys = process.env['FLICKER_PAY_TEST_KEYS']?.trim() === 'allowed';

  // All or none: without them no message goes out by itself.
  const whatsAppNames = [
    'WHATSAPP_BUSINESS_ID',
    'WHATSAPP_NUMBER_ID',
    'WHATSAPP_TOKEN',
    'WHATSAPP_APP_SECRET',
    'WHATSAPP_VERIFY_TOKEN',
    'WHATSAPP_GUEST_KEY',
    'WHATSAPP_LINKS',
  ] as const;
  const whatsApp = whatsAppNames.some((n) => process.env[n]?.trim())
    ? {
        meta: createMeta({
          businessId: requiredEnv(whatsAppNames[0]),
          numberId: requiredEnv(whatsAppNames[1]),
          token: requiredEnv(whatsAppNames[2]),
          appSecret: requiredEnv(whatsAppNames[3]),
          verifyToken: requiredEnv(whatsAppNames[4]),
          links: requiredEnv(whatsAppNames[6]),
        }),
        guestKey: requiredEnv(whatsAppNames[5]),
        links: requiredEnv(whatsAppNames[6]),
      }
    : undefined;

  let closing = false;
  const api = await startApi({
    urls: {
      control: controlUrl,
      data: dataUrl,
      auth: authUrl,
      admin: adminUrl,
      jobs: jobsUrl,
      jobsData: jobsDataUrl,
    },
    secret: authSigningValue,
    baseUrl: authBaseUrl,
    allowedOrigins,
    allowLoopbackHttp,
    emailAdapter: createBrevoEmailAdapter({
      apiKey: brevoKey,
      senderEmail: brevoSenderEmail,
      senderName: name,
    }),
    name,
    logger,
    port,
    ...(backupStatus ? { backupStatus } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(pay !== undefined ? { pay: { service: pay, allowTestKeys } } : {}),
    ...(whatsApp !== undefined ? { whatsApp } : {}),
    docks,
    eventConsumers,
    syncKinds,
    onError: () => {
      logger.error('server.error');
      shutdown(1);
    },
  });

  function shutdown(exitCode: number) {
    if (closing) return;
    closing = true;
    void api.stop().then((clean) => {
      if (clean) logger.info('server.stopped');
      else logger.error('server.error');
      process.exit(clean ? exitCode : 1);
    });
  }

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
}

process.on('unhandledRejection', () => {
  logger.error('server.error');
  process.exit(1);
});

process.on('uncaughtException', () => {
  logger.error('server.error');
  process.exit(1);
});

main().catch(() => {
  // Never print env values or raw startup errors.
  logger.error('server.error');
  process.exit(1);
});
