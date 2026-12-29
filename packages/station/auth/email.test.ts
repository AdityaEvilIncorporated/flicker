import { describe, expect, test } from 'vitest';
import { createBrevoEmailAdapter, createTestEmailAdapter } from './email';

describe('test email adapter', () => {
  test('stores messages in memory, finds latest case-insensitively, and clears', async () => {
    const adapter = createTestEmailAdapter();
    await adapter.send({
      to: 'Owner@Example.com',
      subject: 'Code 1',
      text: 'First code',
    });
    await adapter.send({
      to: 'owner@example.com',
      subject: 'Code 2',
      text: 'Second code',
    });
    expect(adapter.outbox).toHaveLength(2);
    expect(adapter.lastFor('OWNER@EXAMPLE.COM')?.subject).toBe('Code 2');
    expect(adapter.lastFor('missing@example.com')).toBeUndefined();
    adapter.clear();
    expect(adapter.outbox).toHaveLength(0);
  });
});

describe('Brevo email adapter', () => {
  test('posts expected JSON payload over HTTPS with injected fetch', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;
    const adapter = createBrevoEmailAdapter({
      apiKey: 'fake-key-for-test',
      senderEmail: 'NoReply@Example.com',
      senderName: 'Flicker Test',
      fetch: async (input, init) => {
        seenUrl = String(input);
        seenInit = init;
        return new Response(JSON.stringify({ messageId: 'ok' }), { status: 201 });
      },
    });

    await adapter.send({
      to: 'owner@example.com',
      subject: 'Your code',
      text: 'Code body',
    });

    expect(seenUrl).toBe('https://api.brevo.com/v3/smtp/email');
    expect(seenInit?.method).toBe('POST');
    expect(seenInit?.redirect).toBe('error');
    expect(seenInit?.signal).toBeInstanceOf(AbortSignal);
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers['api-key']).toBe('fake-key-for-test');
    expect(JSON.parse(String(seenInit?.body))).toEqual({
      sender: { name: 'Flicker Test', email: 'noreply@example.com' },
      to: [{ email: 'owner@example.com' }],
      subject: 'Your code',
      textContent: 'Code body',
    });
  });

  test('rejects non-HTTPS endpoints, CRLF injection, and invalid senderEmail', async () => {
    expect(() =>
      createBrevoEmailAdapter({
        apiKey: 'fake-key',
        senderEmail: 'noreply@example.com',
        apiUrl: 'http://api.brevo.com/v3/smtp/email',
      }),
    ).toThrow('Brevo API URL must use HTTPS');

    expect(() =>
      createBrevoEmailAdapter({
        apiKey: 'fake-key\r\nX-Injected: 1',
        senderEmail: 'noreply@example.com',
      }),
    ).toThrow('Invalid Brevo API key');

    expect(() =>
      createBrevoEmailAdapter({
        apiKey: 'fake-key',
        senderEmail: 'not-an-email',
      }),
    ).toThrow('Invalid Brevo sender email');

    expect(() =>
      createBrevoEmailAdapter({
        apiKey: 'fake-key',
        senderEmail: 'noreply@example.com',
        senderName: 'Flicker\nBad',
      }),
    ).toThrow('Invalid Brevo sender name');

    const adapter = createBrevoEmailAdapter({
      apiKey: 'fake-key-value',
      senderEmail: 'noreply@example.com',
      fetch: async () => new Response('sensitive-provider-detail-marker', { status: 500 }),
    });

    await expect(
      adapter.send({
        to: 'owner@example.com\r\nBcc: evil@example.com',
        subject: 'Your code',
        text: 'body',
      }),
    ).rejects.toThrow('Invalid recipient email');

    await expect(
      adapter.send({
        to: 'owner@example.com',
        subject: 'Your code\r\nBcc: evil@example.com',
        text: 'body',
      }),
    ).rejects.toThrow('Invalid email subject');
  });

  test('throws a safe error on non-2xx responses and network errors', async () => {
    const statusAdapter = createBrevoEmailAdapter({
      apiKey: 'fake-key-value',
      senderEmail: 'noreply@example.com',
      fetch: async () => new Response('sensitive-provider-detail-marker', { status: 500 }),
    });

    await expect(
      statusAdapter.send({
        to: 'marker-user@example.com',
        subject: 'Your code',
        text: 'marker-body-value',
      }),
    ).rejects.toMatchObject({ message: 'Email delivery failed', status: 500 });

    const networkAdapter = createBrevoEmailAdapter({
      apiKey: 'fake-key-value',
      senderEmail: 'noreply@example.com',
      timeoutMs: 50,
      fetch: async () => {
        throw new TypeError('connect ECONNREFUSED sensitive-host-marker');
      },
    });

    await expect(
      networkAdapter.send({
        to: 'marker-user@example.com',
        subject: 'Your code',
        text: 'marker-body-value',
      }),
    ).rejects.toMatchObject({ message: 'Email delivery failed', status: undefined });
  });
});
