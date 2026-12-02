import type { WalletSyncStateRepository } from '@/lib/midnight/wallet/sync-cache/wallet-sync-state-repository'
import { walletSyncStateName } from '@/lib/midnight/wallet/sync-cache/wallet-sync-state'
import type {
  WalletSyncKey,
  WalletSyncStore,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'

/**
 * A {@link WalletSyncStore} over one row per key, where a removed state keeps its row with a null
 * text, and which opens no transaction because one wallet has one writer.
 */
export class WalletSyncStoreSQLImpl implements WalletSyncStore {
  private readonly repository: WalletSyncStateRepository

  constructor(repository: WalletSyncStateRepository) {
    this.repository = repository
  }

  async read(key: WalletSyncKey): Promise<string | undefined> {
    const state = await this.repository.get(walletSyncStateName(key))
    return state?.text ?? undefined
  }

  async write(key: WalletSyncKey, text: string): Promise<void> {
    const name = walletSyncStateName(key)
    const existing = await this.repository.get(name)
    const now = new Date()
    if (existing === undefined) {
      await this.repository.create({ name, text, createTime: now, updateTime: now })
      return
    }
    await this.repository.update({ ...existing, text, updateTime: now })
  }

  async remove(key: WalletSyncKey): Promise<void> {
    const existing = await this.repository.get(walletSyncStateName(key))
    if (existing === undefined) {
      return
    }
    await this.repository.update({ ...existing, text: null, updateTime: new Date() })
  }
}
