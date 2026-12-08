import type { MidnightNetworkConfig } from '@/lib/config/midnight-network-config'
import { caughtError, type Logger } from '@/lib/logging/logger'
import {
  type AccountKeys,
  initialiseWalletFacade,
  newWalletHistory,
  SKIP_LEDGER_V8_DUST_HISTORY,
  type WalletFacade,
} from '@/lib/midnight/wallet/seed-wallet-facade'
import { storeFailureOf } from '@/lib/midnight/wallet/sync-cache/store-failure'
import type { WalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain'
import { readChainAnchor } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain-indexer'
import { WALLET_SYNC_FORMAT_VERSION } from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import {
  captureWalletSnapshots,
  type RestoredWalletState,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-facade-state'
import { walletSyncIdentityOf } from '@/lib/midnight/wallet/sync-cache/wallet-sync-identity'
import type {
  WalletSyncKey,
  WalletSyncStore,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import { validateWalletSyncState } from '@/lib/midnight/wallet/sync-cache/wallet-sync-validation'
import { WalletSyncWriter } from '@/lib/midnight/wallet/sync-cache/wallet-sync-writer'
import {
  type WalletSyncProgress,
  walletSyncProgress,
} from '@/lib/midnight/wallet/wallet-sync-progress'

/**
 * Opens a wallet facade started and synced, resuming from the state saved in `params.store` when
 * it is valid for this wallet and its chain, and keeps that state current while the wallet runs: on
 * an interval, once when the first sync completes, and on {@link OpenedCachedWallet.stop}. An open
 * that fails or is aborted stops the facade it built and writes no state.
 *
 * @param seams - The SDK calls a test replaces.
 * @throws {Error} If the chain cannot be read, a deployed network's indexer is behind the saved
 *   state, or building, starting or syncing the facade fails.
 * @throws `params.signal`'s reason, if it aborts before the first sync completes.
 */
export async function openCachedWallet(
  params: OpenCachedWalletParams,
  seams: CachedWalletSeams = SDK_SEAMS,
): Promise<OpenedCachedWallet> {
  const { keys, config, syncBatchSize, store, logger, signal } = params
  signal?.throwIfAborted()
  const onProgress = params.onProgress ?? (() => undefined)
  const { networkId } = config
  const { addresses } = walletSyncIdentityOf(keys, networkId, SKIP_LEDGER_V8_DUST_HISTORY)
  const key: WalletSyncKey = { networkId, unshieldedAddress: addresses.unshielded }
  const chain: WalletSyncChain = {
    readBlock: async (height) => {
      signal?.throwIfAborted()
      return params.chain.readBlock(height, signal)
    },
    readTip: async () => {
      signal?.throwIfAborted()
      return params.chain.readTip(signal)
    },
  }

  let onAbort = (): void => undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(signal?.reason)
    }
  })
  // An abort between two races rejects this promise while nothing awaits it.
  aborted.catch(() => undefined)
  signal?.addEventListener('abort', onAbort)

  let facade: WalletFacade | undefined
  let writer: WalletSyncWriter | undefined
  let subscription: { unsubscribe(): void } | undefined
  const stopFacade = async (running: WalletFacade): Promise<void> => {
    try {
      await running.stop()
    } catch (caught) {
      logger.warn('wallet facade stop failed', { networkId, err: caughtError(caught) })
    }
  }
  try {
    const restored = await Promise.race([loadWalletSyncState({ ...params, chain }, key), aborted])
    const chainAnchor = await Promise.race([readChainAnchor(chain, signal), aborted])
    if (chainAnchor === undefined) {
      logger.info('wallet sync state not kept: no block past genesis', { networkId })
    }

    const history = restored?.history ?? newWalletHistory()
    const built = await seams.initialise(
      keys,
      config,
      syncBatchSize,
      restored === undefined ? { history } : { restored },
    )
    facade = built
    signal?.throwIfAborted()
    writer =
      chainAnchor === undefined
        ? undefined
        : new WalletSyncWriter(
            store,
            key,
            {
              formatVersion: WALLET_SYNC_FORMAT_VERSION,
              networkId,
              addresses,
              chainAnchor,
              skipLedgerV8DustHistory: SKIP_LEDGER_V8_DUST_HISTORY,
            },
            () => seams.capture(built, history),
            logger,
            restored?.snapshots,
          )
    const sync = async (): Promise<void> => {
      // Subscribed before the start, which holds the shielded wallet until DUST's first pass ends.
      subscription = built.state().subscribe((state) => {
        onProgress(walletSyncProgress(state))
      })
      await built.start(keys.seeds)
      // An abort during the start has already run the catch below, which a writer started here would outlive.
      signal?.throwIfAborted()
      writer?.start()
      await built.waitForSyncedState()
    }
    await Promise.race([sync(), aborted])
  } catch (caught) {
    // A wallet that never synced has no state worth saving, and cancel() captures nothing.
    await writer?.cancel()
    if (facade !== undefined) await stopFacade(facade)
    throw caught
  } finally {
    subscription?.unsubscribe()
    signal?.removeEventListener('abort', onAbort)
  }
  await writer?.flush(true)

  const opened = facade
  let stopping: Promise<void> | undefined
  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      await writer?.stop()
      await stopFacade(opened)
    })()
    return stopping
  }
  return { facade: opened, stop }
}

/** The wallet {@link openCachedWallet} opens and where its sync state is kept. */
export interface OpenCachedWalletParams {
  readonly keys: AccountKeys
  /** The network the facade connects to. */
  readonly config: MidnightNetworkConfig
  /** Indexer events the shielded and DUST wallets apply per batch. */
  readonly syncBatchSize: number
  readonly store: WalletSyncStore
  /** Reads the chain `config` names. */
  readonly chain: WalletSyncChain
  /** Names the wallet in its bound fields. */
  readonly logger: Logger
  /** Receives each position of the first sync. */
  readonly onProgress?: (progress: WalletSyncProgress) => void
  /** Aborting it before the first sync completes rejects the open with its reason, ends the open's chain reads and stops the facade with no state written. */
  readonly signal?: AbortSignal
}

/** A wallet opened by {@link openCachedWallet}. */
export interface OpenedCachedWallet {
  readonly facade: WalletFacade
  /** Writes the sync state one last time if it changed, then stops the facade, once however often it is called, and resolves with a failed facade stop logged. */
  stop(): Promise<void>
}

/** The SDK calls {@link openCachedWallet} makes, which a test replaces. */
export interface CachedWalletSeams {
  readonly initialise: typeof initialiseWalletFacade
  readonly capture: typeof captureWalletSnapshots
}

/** The wallet SDK itself. */
export const SDK_SEAMS: CachedWalletSeams = {
  initialise: initialiseWalletFacade,
  capture: captureWalletSnapshots,
}

/** {@link openCachedWallet} as a wallet's owner receives it, with everything but the wallet bound. */
export type OpenWallet = (
  keys: AccountKeys,
  onProgress: (progress: WalletSyncProgress) => void,
  signal: AbortSignal,
) => Promise<OpenedCachedWallet>

/**
 * Reads the wallet's saved state and validates it, removing a refused one.
 *
 * @returns The restored state, or undefined when the wallet syncs from scratch.
 * @throws {Error} If the validation cannot read the chain.
 * @throws `signal`'s reason, if it has aborted by the end of the read or of the validation, before anything is logged or removed.
 */
async function loadWalletSyncState(
  { keys, config, syncBatchSize, store, chain, logger, signal }: OpenCachedWalletParams,
  key: WalletSyncKey,
): Promise<RestoredWalletState | undefined> {
  const { networkId } = config
  let text: string | undefined
  try {
    text = await store.read(key)
  } catch (caught) {
    signal?.throwIfAborted()
    logger.warn('wallet sync state not read', { networkId, err: storeFailureOf(caught) })
    return undefined
  }
  signal?.throwIfAborted()
  if (text === undefined) return undefined
  const validated = await validateWalletSyncState(text, keys, config, syncBatchSize, chain)
  signal?.throwIfAborted()
  if ('snapshots' in validated) {
    logger.info('wallet sync state restored', { networkId })
    return validated
  }
  logger.warn('wallet sync state refused', {
    networkId,
    outcome: validated.rejection,
    err: new Error(validated.detail),
  })
  try {
    await store.remove(key)
  } catch (caught) {
    logger.warn('wallet sync state not removed', { networkId, err: storeFailureOf(caught) })
  }
  return undefined
}
