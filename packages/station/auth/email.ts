import { z } from 'zod';

/** Outbound email message passed to the single email adapter (L-019). */
export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export interface EmailAdapter {
  send(message: EmailMessage): Promise<void>;
}

export interface TestEmailAdapter extends EmailAdapter {
  readonly outbox: readonly EmailMessage[];
  lastFor(email: string): EmailMessage | undefined;
  clear(): void;
}

/**
 * The mail was not taken. `status` is the provider's answer as a number, or missing when there was
 * no answer. Nothing else about it is kept (L-039).
 */
export class EmailNotSentError extends Error {
  readonly status: number | undefined;
  constructor(status?: number) {
    super('Email delivery failed');
    this.name = 'EmailNotSentError';
    this.status = status;
  }
}

const CRLF_RE = /[\r\n]/;

function assertNoCrlf(value: string, label: string): void {
  if (CRLF_RE.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
}

/** In-memory email adapter for tests and local work; needs no external account. */
export function createTestEmailAdapter(): TestEmailAdapter {
  const messages: EmailMessage[] = [];
  return {
    get outbox() {
      return messages;
    },
    async send(message) {
      messages.push({
        to: message.to.trim().toLowerCase(),
        subject: message.subject,
        text: message.text,
      });
    },
    lastFor(email) {
      const normalized = email.trim().toLowerCase();
      for (let i = messages.length - 1; i >= 0; i--) {
        const entry = messages[i];
        if (entry !== undefined && entry.to === normalized) {
          return entry;
        }
      }
      return undefined;
    },
    clear() {
      messages.length = 0;
    },
  };
}

export interface BrevoEmailAdapterOptions {
  readonly apiKey: string;
  readonly senderEmail: string;
  readonly senderName?: string;
  readonly apiUrl?: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof globalThis.fetch;
}

const DEFAULT_BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const DEFAULT_TIMEOUT_MS = 10_000;

/** Brevo transactional email adapter behind the single EmailAdapter interface. */
export function createBrevoEmailAdapter(options: BrevoEmailAdapterOptions): EmailAdapter {
  assertNoCrlf(options.apiKey, 'Brevo API key');
  assertNoCrlf(options.senderEmail, 'Brevo sender email');
  const rawSenderName = options.senderName ?? 'Flicker';
  assertNoCrlf(rawSenderName, 'Brevo sender name');

  const key = options.apiKey.trim();
  const senderEmail = options.senderEmail.trim().normalize('NFC').toLowerCase();
  const senderName = rawSenderName.trim();
  const apiUrl = options.apiUrl ?? DEFAULT_BREVO_API_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetch ?? globalThis.fetch;

  if (key.length === 0) throw new Error('Missing Brevo API key');
  if (!z.email().safeParse(senderEmail).success) throw new Error('Invalid Brevo sender email');
  if (senderName.length === 0) throw new Error('Missing Brevo sender name');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new Error('Invalid Brevo timeout');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(apiUrl);
  } catch {
    throw new Error('Invalid Brevo API URL');
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Brevo API URL must use HTTPS');
  }

  return {
    async send(message) {
      assertNoCrlf(message.to, 'recipient email');
      assertNoCrlf(message.subject, 'email subject');
      const to = message.to.trim().normalize('NFC').toLowerCase();
      if (!z.email().safeParse(to).success) {
        throw new Error('Email delivery failed');
      }

      let response: Response;
      try {
        response = await fetchImpl(parsedUrl.toString(), {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            'api-key': key,
          },
          body: JSON.stringify({
            sender: { name: senderName, email: senderEmail },
            to: [{ email: to }],
            subject: message.subject,
            textContent: message.text,
          }),
        });
      } catch {
        // Never include recipient, body, API key, or network error details (L-039).
        throw new EmailNotSentError();
      }
      const ok = response.ok;
      await response.body?.cancel().catch(() => undefined);
      if (!ok) {
        // Never include recipient, body, API key, or provider response text (L-039).
        throw new EmailNotSentError(response.status);
      }
    },
  };
}
