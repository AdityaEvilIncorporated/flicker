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
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers['api-key']).toBe('fake-key-for-test');
    expect(JSON.parse(String(seenInit?.body))).toEqual({
      sender: { name: 'Flicker Test', email: 'noreply@example.com' },
      to: [{ email: 'owner@example.com' }],
      subject: 'Your code',
      textContent: 'Code body',
    });
  });

  test('rejects non-HTTPS endpoints and throws a safe error on delivery failure', async () => {
    expect(() =>
      createBrevoEmailAdapter({
        apiKey: 'fake-key',
        senderEmail: 'noreply@example.com',
        apiUrl: 'http://api.brevo.com/v3/smtp/email',
      }),
    ).toThrow('Brevo API URL must use HTTPS');

    const adapter = createBrevoEmailAdapter({
      apiKey: 'fake-key-value',
      senderEmail: 'noreply@example.com',
      fetch: async () => new Response('sensitive-provider-detail-marker', { status: 500 }),
    });

    await expect(
      adapter.send({
        to: 'marker-user@example.com',
        subject: 'Your code',
        text: 'marker-body-value',
      }),
    ).rejects.toThrow(/^Email delivery failed$/);
  });
});
