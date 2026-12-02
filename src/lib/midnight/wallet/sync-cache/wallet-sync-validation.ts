import type { MidnightNetworkConfig } from '@/lib/config/midnight-network-config'
import {
  type AccountKeys,
  SKIP_LEDGER_V8_DUST_HISTORY,
} from '@/lib/midnight/wallet/seed-wallet-facade'
import type { WalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain'
import { checkWalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain-check'
import type { WalletSyncRefusal } from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import { checkWalletSyncEnvelope } from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope-check'
import {
  type RestoredWalletState,
  restoreWalletState,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-facade-state'
import { walletSyncIdentityOf } from '@/lib/midnight/wallet/sync-cache/wallet-sync-identity'

/**
 * Validates a stored sync state for the wallet being opened, without acting on the outcome: the
 * check against the wallet, the check against the chain, then a trial restore through the SDK.
 *
 * @param text - The stored text.
 * @param keys - The keys of the wallet being opened.
 * @param config - The network the facade will connect to.
 * @param syncBatchSize - The batch size the facade built from the result will sync with.
 * @param chain - Reads the wallet's chain.
 * @returns The restored state, or the first refusal.
 * @throws {Error} If the chain cannot be read or a deployed network's indexer is behind the seen
 *   block, neither of which says anything about the state.
 */
export async function validateWalletSyncState(
  text: string,
  keys: AccountKeys,
  config: MidnightNetworkConfig,
  syncBatchSize: number,
  chain: WalletSyncChain,
): Promise<RestoredWalletState | WalletSyncRefusal> {
  const identity = walletSyncIdentityOf(keys, config.networkId, SKIP_LEDGER_V8_DUST_HISTORY)
  const checked = await checkWalletSyncEnvelope(text, identity)
  if (!('envelope' in checked)) return checked
  const offChain = await checkWalletSyncChain(checked.envelope, chain)
  if (offChain !== undefined) return offChain
  return restoreWalletState(checked.envelope, config, syncBatchSize)
}
