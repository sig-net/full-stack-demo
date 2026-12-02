import { InMemoryTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk-abstractions'
import { Lifecycle } from '@midnightntwrk/wallet-sdk-capabilities/transactionLifecycle'
import {
  lifecycleTransactionTraits,
  type LifecycleTx,
  mergeWalletEntries,
  type ResolvedConfiguration,
  WalletEntrySchema,
  WalletFacade,
} from '@midnightntwrk/wallet-sdk-facade'
import type { DustWalletClass } from '@midnightntwrk/wallet-sdk-dust-wallet'
import type { ShieldedWalletClass } from '@midnightntwrk/wallet-sdk-shielded'
import {
  UnshieldedWallet,
  type UnshieldedWalletClass,
} from '@midnightntwrk/wallet-sdk-unshielded-wallet'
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
 * @param classes - The sub-wallet classes the snapshots are restored with.
 * @returns The restored state, or a `snapshot-unreadable` refusal naming the first part the SDK refused.
 */
export async function restoreWalletState(
  envelope: WalletSyncEnvelope,
  config: MidnightNetworkConfig,
  syncBatchSize: number,
  classes: TrialWalletClasses = SDK_WALLET_CLASSES,
): Promise<RestoredWalletState | WalletSyncRefusal> {
  const { snapshots } = envelope
  // The SDK's error quotes the snapshot it could not parse, transactions included, so only its kind is read.
  const unreadable = (
    part: string,
    error: { readonly _tag?: unknown; readonly name: string },
  ): WalletSyncRefusal => {
    // oxlint-disable-next-line no-underscore-dangle -- `_tag` is where the SDK's tagged errors name their kind.
    const kind = typeof error._tag === 'string' ? error._tag : error.name
    return {
      rejection: 'snapshot-unreadable',
      detail: `the ${part} snapshot cannot be restored: ${kind}`,
    }
  }
  const history = InMemoryTransactionHistoryStorage.tryRestore(
    snapshots.transactionHistory,
    WalletEntrySchema,
    mergeWalletEntries,
  )
  if (Either.isLeft(history)) return unreadable('transaction history', history.left)
  const cfg = WalletFacade.resolveConfiguration(walletFacadeConfiguration(config, history.right))
  const lifecycle = Lifecycle.deserialize(
    snapshots.transactionLifecycle,
    lifecycleTransactionTraits(cfg.forks.v9),
  )
  if (Either.isLeft(lifecycle)) return unreadable('transaction lifecycle', lifecycle.left)
  const shielded = classes.shielded(cfg, syncBatchSize).tryRestore(snapshots.shielded)
  const unshielded = classes.unshielded(cfg, syncBatchSize).tryRestore(snapshots.unshielded)
  const dust = classes.dust(cfg, syncBatchSize).tryRestore(snapshots.dust)
  await Promise.all([
    Either.isRight(shielded) ? shielded.right.stop() : undefined,
    Either.isRight(unshielded) ? unshielded.right.stop() : undefined,
    Either.isRight(dust) ? dust.right.stop() : undefined,
  ])
  if (Either.isLeft(shielded)) return unreadable('shielded', shielded.left)
  if (Either.isLeft(unshielded)) return unreadable('unshielded', unshielded.left)
  if (Either.isLeft(dust)) return unreadable('dust', dust.left)
  return {
    snapshots,
    savedAt: envelope.savedAt,
    history: history.right,
    lifecycle: lifecycle.right,
  }
}

/** Builds each sub-wallet class a trial restore reads its snapshot with. */
export interface TrialWalletClasses {
  readonly shielded: (
    cfg: ResolvedConfiguration,
    syncBatchSize: number,
  ) => Pick<ShieldedWalletClass, 'tryRestore'>
  readonly unshielded: (
    cfg: ResolvedConfiguration,
    syncBatchSize: number,
  ) => Pick<UnshieldedWalletClass, 'tryRestore'>
  readonly dust: (
    cfg: ResolvedConfiguration,
    syncBatchSize: number,
  ) => Pick<DustWalletClass, 'tryRestore'>
}

/** The wallet SDK's own classes, configured as every demo facade configures them. */
export const SDK_WALLET_CLASSES: TrialWalletClasses = {
  shielded: shieldedWalletClass,
  unshielded: (cfg) => UnshieldedWallet(cfg),
  dust: dustWalletClass,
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
