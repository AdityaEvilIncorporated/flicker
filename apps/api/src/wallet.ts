import {
  createGoogleWallet,
  createWalletPasses,
  type WalletPasses,
} from '@flicker/dock-punch-card';
import { parseAllowedOriginsEnv } from '@flicker/station';

const NAMES = ['GOOGLE_WALLET_ISSUER_ID', 'GOOGLE_WALLET_KEY'] as const;

/** Guests' punch cards in Google Wallet. Without the two settings there are none, and no button. */
export function walletFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  mayUse: (tenantId: string) => boolean,
): WalletPasses | undefined {
  const [issuerId, key] = NAMES.map((name) => env[name]?.trim());
  if (!issuerId && !key) return undefined;
  if (!issuerId || !key) throw new Error(`Only one of ${NAMES.join(' and ')} is set`);
  const origins = parseAllowedOriginsEnv(env['FLICKER_ALLOWED_ORIGINS'] ?? '');
  const origin = origins.find((known) => new URL(known).hostname.startsWith('order.'));
  if (origin === undefined) throw new Error('FLICKER_ALLOWED_ORIGINS has no address for diners');
  return createWalletPasses({ wallet: createGoogleWallet({ issuerId, key, origin }), mayUse });
}
