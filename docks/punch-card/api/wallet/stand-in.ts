import { WalletError, type Wallet } from './google';

/** Google Wallet for tests. A guest "adds" their card as soon as they have the link. */
export function standInWallet(origin: string) {
  const passes = new Map<string, Record<string, unknown>>();
  /** Counts down with each request: Google does not answer. */
  const state = { failures: 0 };
  const reach = async () => {
    await Promise.resolve();
    if (state.failures === 0) return;
    state.failures -= 1;
    throw new WalletError('Google Wallet did not answer');
  };
  const wallet: Wallet = {
    issuerId: '3388000000000000000',
    origin,
    async put(_kind, id, content) {
      await reach();
      passes.set(id, { ...passes.get(id), ...content });
    },
    async change(_kind, id, content) {
      await reach();
      if (!passes.has(id)) return false;
      passes.set(id, { ...passes.get(id), ...content });
      return true;
    },
    link: (objectId) => `https://pay.google.com/gp/v/save/${objectId}`,
  };
  return { wallet, passes, state };
}
