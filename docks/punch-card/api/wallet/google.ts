import { createSign } from 'node:crypto';
import { z } from 'zod';

/** A class is a restaurant's card, an object is one guest's. The names are Google's. */
export type PassKind = 'loyaltyClass' | 'loyaltyObject';

/** Google Wallet, or a stand-in for tests. */
export interface Wallet {
  /** Our number at Google. Every id begins with it. */
  readonly issuerId: string;
  /** The diner app's address, such as `https://order.example.com`. */
  readonly origin: string;
  /** Makes it, or changes what is there. */
  put(kind: PassKind, id: string, content: object): Promise<void>;
  /**
   * False when nobody has put it in a wallet. That is asked first: then Google is told only the id, and
   * nothing of the content.
   */
  change(kind: PassKind, id: string, content: object): Promise<boolean>;
  /** The page at Google where the guest adds the pass. */
  link(objectId: string, classId: string): string;
}

const API = 'https://walletobjects.googleapis.com/walletobjects/v1';
const SIGN_IN = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/wallet_object.issuer';
const ANSWER_MS = 10_000;

const keyFile = z.object({
  client_email: z.email(),
  private_key: z.string().includes('PRIVATE KEY'),
});
const token = z.object({ access_token: z.string().min(1), expires_in: z.number() });

/** Says which request failed and how. What Google answered may quote the pass, so it is left out. */
export class WalletError extends Error {}

/**
 * `key` is the service account's file, as base64, because a setting holds no line breaks or quotes.
 * https://developers.google.com/wallet/reference/rest
 */
export function createGoogleWallet({
  issuerId,
  key,
  origin,
  fetch: ask = fetch,
  now = Date.now,
}: {
  readonly issuerId: string;
  readonly key: string;
  readonly origin: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}): Wallet {
  if (!/^\d{5,30}$/.test(issuerId)) throw new Error('The Google Wallet issuer id is not a number');
  const account = (() => {
    try {
      return keyFile.parse(JSON.parse(Buffer.from(key, 'base64').toString('utf8')));
    } catch {
      // Without the cause, which would quote the key.
      throw new Error('The Google Wallet key is not a service account’s file as base64');
    }
  })();

  const sign = (claims: object) => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: account.client_email, iat: Math.floor(now() / 1000), ...claims })}`;
    return `${text}.${createSign('RSA-SHA256').update(text).sign(account.private_key, 'base64url')}`;
  };

  const reach = async (url: string, init: RequestInit) => {
    try {
      return await ask(url, { ...init, signal: AbortSignal.timeout(ANSWER_MS) });
    } catch {
      throw new WalletError('Google Wallet did not answer');
    }
  };

  let access: { readonly token: string; readonly until: number } | undefined;
  const signedIn = async () => {
    if (access !== undefined && access.until > now()) return access.token;
    const res = await reach(SIGN_IN, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: sign({ aud: SIGN_IN, scope: SCOPE, exp: Math.floor(now() / 1000) + 3600 }),
      }),
    });
    const got = token.safeParse(res.ok ? await res.json().catch(() => undefined) : undefined);
    if (!got.success) throw new WalletError(`Google Wallet sign-in: ${res.status}`);
    access = { token: got.data.access_token, until: now() + (got.data.expires_in - 60) * 1000 };
    return access.token;
  };

  const send = async (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    allowed: number,
    body?: object,
  ) => {
    const res = await reach(`${API}/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await signedIn()}`,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    await res.body?.cancel();
    if (res.status === 401) access = undefined;
    if (!res.ok && res.status !== allowed) {
      throw new WalletError(`Google Wallet ${method} ${path.split('/')[0]}: ${res.status}`);
    }
    return res.ok;
  };

  const at = (kind: PassKind, id: string) => `${kind}/${encodeURIComponent(id)}`;
  const patch: Wallet['change'] = (kind, id, content) => send('PATCH', at(kind, id), 404, content);

  return {
    issuerId,
    origin,
    change: async (kind, id, content) =>
      (await send('GET', at(kind, id), 404)) && (await patch(kind, id, content)),
    async put(kind, id, content) {
      if (await patch(kind, id, content)) return;
      // Made by another request meanwhile: then that one is changed.
      if (await send('POST', kind, 409, { id, ...content })) return;
      await patch(kind, id, content);
    },
    link: (objectId, classId) =>
      `https://pay.google.com/gp/v/save/${sign({
        aud: 'google',
        typ: 'savetowallet',
        origins: [origin],
        payload: { loyaltyObjects: [{ id: objectId, classId }] },
      })}`,
  };
}
