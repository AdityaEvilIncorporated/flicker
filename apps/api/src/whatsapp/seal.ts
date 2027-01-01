import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface Seal {
  close(text: string, belongsTo: string): string;
  /** Throws when the key is another one, or the text was moved here from somewhere else. */
  open(sealed: string, belongsTo: string): string;
}

/** Encrypts what gives access to a restaurant's account. `key`: 64 hex letters. */
export function createSeal(key: string): Seal {
  if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error('The key has the wrong form');
  const secret = Buffer.from(key, 'hex');
  return {
    close(text, belongsTo) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', secret, iv).setAAD(Buffer.from(belongsTo));
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return ['v1', ...[iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url'))].join('.');
    },
    open(sealed, belongsTo) {
      const [version, ...parts] = sealed.split('.');
      const [iv, tag, data] = parts.map((p) => Buffer.from(p, 'base64url'));
      if (version !== 'v1' || iv === undefined || tag?.length !== 16 || data === undefined) {
        throw new Error('Not a sealed text');
      }
      const open = createDecipheriv('aes-256-gcm', secret, iv, { authTagLength: 16 })
        .setAAD(Buffer.from(belongsTo))
        .setAuthTag(tag);
      return Buffer.concat([open.update(data), open.final()]).toString('utf8');
    },
  };
}
