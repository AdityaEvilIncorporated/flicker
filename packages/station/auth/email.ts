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
  readonly fetch?: typeof globalThis.fetch;
}

const DEFAULT_BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';

/** Brevo transactional email adapter behind the single EmailAdapter interface. */
export function createBrevoEmailAdapter(options: BrevoEmailAdapterOptions): EmailAdapter {
  const key = options.apiKey.trim();
  const senderEmail = options.senderEmail.trim().toLowerCase();
  const senderName = (options.senderName ?? 'Flicker').trim();
  const apiUrl = options.apiUrl ?? DEFAULT_BREVO_API_URL;
  const fetchImpl = options.fetch ?? globalThis.fetch;

  if (key.length === 0) throw new Error('Missing Brevo API key');
  if (senderEmail.length === 0) throw new Error('Missing Brevo sender email');
  if (senderName.length === 0) throw new Error('Missing Brevo sender name');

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
      const response = await fetchImpl(parsedUrl.toString(), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'api-key': key,
        },
        body: JSON.stringify({
          sender: { name: senderName, email: senderEmail },
          to: [{ email: message.to }],
          subject: message.subject,
          textContent: message.text,
        }),
      });
      if (!response.ok) {
        // Never include recipient, body, API key, or provider response text (L-039).
        throw new Error('Email delivery failed');
      }
    },
  };
}
