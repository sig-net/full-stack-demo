import { InMemoryTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk-abstractions'
import { Lifecycle } from '@midnightntwrk/wallet-sdk-capabilities/transactionLifecycle'
import {
  lifecycleTransactionTraits,
  type LifecycleTx,
  mergeWalletEntries,
  WalletEntrySchema,
  WalletFacade,
} from '@midnightntwrk/wallet-sdk-facade'
import { UnshieldedWallet } from '@midnightntwrk/wallet-sdk-unshielded-wallet'
import { Either } from 'effect'

import type { MidnightNetworkConfig } from '@/lib/config/midnight-network-config'
import {
  dustWalletClass,
  shieldedWalletClass,
  walletFacadeConfiguration,
  type WalletHistoryStorage,
} from '@/lib/midnight/wallet/seed-wallet-facade'
import type {
  WalletSyncEnvelope,
  WalletSyncRefusal,
  WalletSyncSnapshots,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'

/** A saved sync state the SDK has restored once, ready to build a facade from. */
export interface RestoredWalletState {
  readonly snapshots: WalletSyncSnapshots
  /** When the state was saved, as the envelope records it. */
  readonly savedAt: string
  readonly history: WalletHistoryStorage
  readonly lifecycle: Lifecycle.TransactionLifecycle<LifecycleTx>
}

/**
 * Restores every part of a saved sync state through the SDK, in the order history, lifecycle
 * records, sub-wallets, and stops the sub-wallets it restored.
 *
 * @param syncBatchSize - The batch size the facade built from the result will sync with.
 * @returns The restored state, or a `snapshot-unreadable` refusal naming the first part the SDK refused.
 */
export async function restoreWalletState(
  envelope: WalletSyncEnvelope,
  config: MidnightNetworkConfig,
  syncBatchSize: number,
): Promise<RestoredWalletState | WalletSyncRefusal> {
  const { snapshots } = envelope
  const unreadable = (part: string, reason: string): WalletSyncRefusal => ({
    rejection: 'snapshot-unreadable',
    detail: `the ${part} snapshot cannot be restored: ${reason}`,
  })
  const history = InMemoryTransactionHistoryStorage.tryRestore(
    snapshots.transactionHistory,
    WalletEntrySchema,
    mergeWalletEntries,
  )
  if (Either.isLeft(history)) return unreadable('transaction history', history.left.message)
  const cfg = WalletFacade.resolveConfiguration(walletFacadeConfiguration(config, history.right))
  const lifecycle = Lifecycle.deserialize(
    snapshots.transactionLifecycle,
    lifecycleTransactionTraits(cfg.forks.v9),
  )
  if (Either.isLeft(lifecycle)) return unreadable('transaction lifecycle', lifecycle.left.message)
  const shielded = shieldedWalletClass(cfg, syncBatchSize).tryRestore(snapshots.shielded)
  const unshielded = UnshieldedWallet(cfg).tryRestore(snapshots.unshielded)
  const dust = dustWalletClass(cfg, syncBatchSize).tryRestore(snapshots.dust)
  await Promise.all([
    Either.isRight(shielded) ? shielded.right.stop() : undefined,
    Either.isRight(unshielded) ? unshielded.right.stop() : undefined,
    Either.isRight(dust) ? dust.right.stop() : undefined,
  ])
  if (Either.isLeft(shielded)) return unreadable('shielded', shielded.left.message)
  if (Either.isLeft(unshielded)) return unreadable('unshielded', unshielded.left.message)
  if (Either.isLeft(dust)) return unreadable('dust', dust.left.message)
  return {
    snapshots,
    savedAt: envelope.savedAt,
    history: history.right,
    lifecycle: lifecycle.right,
  }
}

/**
 * Serialises a facade's sub-wallets, transaction history and lifecycle records.
 *
 * @param history - The storage the facade was initialised with.
 */
export async function captureWalletSnapshots(
  facade: WalletFacade,
  history: WalletHistoryStorage,
): Promise<WalletSyncSnapshots> {
  const [shielded, unshielded, dust, transactionHistory, transactionLifecycle] = await Promise.all([
    facade.shielded.serializeState(),
    facade.unshielded.serializeState(),
    facade.dust.serializeState(),
    history.serialize(),
    facade.transactionLifecycleService.serializeState(),
  ])
  return { shielded, unshielded, dust, transactionHistory, transactionLifecycle }
}
