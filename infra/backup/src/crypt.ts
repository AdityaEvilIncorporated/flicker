import { open } from 'node:fs/promises';
import { Decrypter, Encrypter } from 'age-encryption';

export function encrypterFor(recipient: string): Encrypter {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  return encrypter;
}

export function decrypterFor(identity: string): Decrypter {
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity.trim());
  return decrypter;
}

/** Forces a file or folder onto the disk, so that a power cut cannot leave an empty one. */
export async function flush(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
