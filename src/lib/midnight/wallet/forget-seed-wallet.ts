import type { LocalStorageSlot } from '@/lib/local-storage-slot'
import { caughtError, type Logger } from '@/lib/logging/logger'
import type { IndexedDbWalletSyncStore } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store-indexeddb'
import type { Wallet } from '@/lib/midnight/wallet/wallet'

/**
 * Ends the wallet of a seed the page forgets and clears every saved sync state, in that order,
 * since the wallet's teardown writes its state once more. A teardown or a clearing that fails is
 * logged, and the returned promise always resolves.
 *
 * @param wallet - The wallet built for the forgotten seed, null when none was.
 */
export async function forgetSeedWallet(
  wallet: Pick<Wallet, 'disconnect'> | null,
  store: Pick<IndexedDbWalletSyncStore, 'removeAll'>,
  logger: Logger,
): Promise<void> {
  if (wallet !== null) {
    try {
      await wallet.disconnect()
    } catch (caught) {
      logger.warn('wallet teardown failed', { err: caughtError(caught) })
    }
  }
  try {
    await store.removeAll()
  } catch (caught) {
    logger.warn('wallet sync states not removed', { err: caughtError(caught) })
  }
}

/**
 * Calls `onChanged` on each notification of the seed's slot that finds it holding anything other
 * than the seed this page installed, which is how a page learns that another tab cleared or
 * replaced the seed.
 *
 * @param installed - The seed this page holds a wallet for or is connecting, null when none.
 * @returns The function that ends the watch.
 */
export function watchStoredSeedChanged(
  seed: Pick<LocalStorageSlot, 'read' | 'subscribe'>,
  installed: () => string | null,
  onChanged: () => void,
): () => void {
  return seed.subscribe(() => {
    const own = installed()
    if (own !== null && seed.read() !== own) onChanged()
  })
}
