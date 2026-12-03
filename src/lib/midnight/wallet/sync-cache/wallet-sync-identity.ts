import { DustAddress, MidnightBech32m } from '@midnightntwrk/wallet-sdk-address-format'

import type { MidnightNetworkId } from '@/lib/config/midnight-network-config'
import type { AccountKeys } from '@/lib/midnight/wallet/seed-wallet-facade'
import { shieldedAddressOf } from '@/lib/midnight/wallet/shielded-address'
import type { WalletSyncIdentity } from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'

/**
 * The identity a saved sync state is checked against, from the wallet's keys alone.
 *
 * @param networkId - The network the addresses are encoded for.
 * @param skipLedgerV8DustHistory - The setting the wallet's DUST sync starts under.
 */
export function walletSyncIdentityOf(
  keys: AccountKeys,
  networkId: MidnightNetworkId,
  skipLedgerV8DustHistory: boolean,
): WalletSyncIdentity {
  const { coinPublicKey, encryptionPublicKey } = keys.shieldedSecretKeys
  const dustPublicKey = keys.dustSecretKey.publicKey
  return {
    networkId,
    addresses: {
      unshielded: keys.unshieldedKeystore.getBech32Address().toString(),
      shielded: shieldedAddressOf(keys.shieldedSecretKeys, networkId),
      dust: MidnightBech32m.encode(networkId, new DustAddress(dustPublicKey)).toString(),
    },
    coinPublicKey,
    encryptionPublicKey,
    dustPublicKey,
    skipLedgerV8DustHistory,
  }
}
