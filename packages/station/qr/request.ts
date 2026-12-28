import { deflateSync } from 'fflate';
import { inflateWithin } from '../offline/client/inflate';
import { toCodes } from './codes';

/** What a diner's phone asks for. Anyone can write one, so nothing in it is believed. */
export interface DinerRequest {
  /** Made once on the diner's phone. Becomes the record's id, so accepting it twice is noticed. */
  readonly id: string;
  /** Such as `qr.order.request`. */
  readonly kind: string;
  readonly body: unknown;
}

const MAX_BYTES = 20_000;
const ID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** For the diner's page. Works without a sign-in and without internet. */
export async function requestCodes({ id, kind, body }: DinerRequest): Promise<readonly string[]> {
  const bytes = new TextEncoder().encode(JSON.stringify([id.toLowerCase(), kind, body]));
  const codes = bytes.length <= MAX_BYTES && (await toCodes('request', deflateSync(bytes)));
  if (!codes) throw new Error('Too large for codes');
  return codes;
}

/** Undefined when it is not a request at all. Says nothing about whether it is true. */
export function readRequest(bytes: Uint8Array): DinerRequest | undefined {
  try {
    const text = new TextDecoder().decode(inflateWithin(bytes, MAX_BYTES));
    const [id, kind, body] = JSON.parse(text) as unknown[];
    if (typeof id !== 'string' || !ID_RE.test(id) || typeof kind !== 'string') return undefined;
    return { id, kind, body };
  } catch {
    return undefined;
  }
}
