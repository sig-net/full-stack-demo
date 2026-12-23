import type {
  WalletSyncKey,
  WalletSyncStore,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'

/** A {@link WalletSyncStore} that lives as long as the object, for tests. */
export class MemoryWalletSyncStore implements WalletSyncStore {
  private readonly texts = new Map<string, string>()

  read(key: WalletSyncKey): Promise<string | undefined> {
    return Promise.resolve(this.texts.get(entryOf(key)))
  }

  write(key: WalletSyncKey, text: string): Promise<void> {
    this.texts.set(entryOf(key), text)
    return Promise.resolve()
  }

  remove(key: WalletSyncKey): Promise<void> {
    this.texts.delete(entryOf(key))
    return Promise.resolve()
  }
}

function entryOf(key: WalletSyncKey): string {
  return JSON.stringify([key.networkId, key.unshieldedAddress])
}
