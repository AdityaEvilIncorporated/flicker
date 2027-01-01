import { generateKeyPairSync } from 'node:crypto';
import { expect, test } from 'vitest';
import { walletFromEnv } from './wallet';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const file = {
  client_email: 'wallet@example.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
};
const both = {
  GOOGLE_WALLET_ISSUER_ID: '3388000000012345678',
  GOOGLE_WALLET_KEY: Buffer.from(JSON.stringify(file)).toString('base64'),
  FLICKER_ALLOWED_ORIGINS: 'https://app.example.com,https://order.example.com',
};

test('no settings, no wallet, and only who may use it is offered it', () => {
  expect(walletFromEnv({}, () => true)).toBeUndefined();
  const passes = walletFromEnv(both, (tenantId) => tenantId === 'ours');
  expect(passes?.offeredBy('ours')).toBe(true);
  expect(passes?.offeredBy('theirs')).toBe(false);
});

test('half of the settings stops the start', () => {
  for (const name of ['GOOGLE_WALLET_ISSUER_ID', 'GOOGLE_WALLET_KEY']) {
    expect(() => walletFromEnv({ ...both, [name]: '' }, () => true)).toThrow('Only one of');
  }
  const noDiners = { ...both, FLICKER_ALLOWED_ORIGINS: 'https://app.example.com' };
  expect(() => walletFromEnv(noDiners, () => true)).toThrow('no address for diners');
});
