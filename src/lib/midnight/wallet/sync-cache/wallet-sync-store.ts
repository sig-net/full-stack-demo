import type { MidnightNetworkId } from '@/lib/config/midnight-network-config'

/** Where the saved sync states of wallets are kept, one text per {@link WalletSyncKey}. */
export interface WalletSyncStore {
  /**
   * @returns The text stored under the key, or undefined when there is none.
   */
  read(key: WalletSyncKey): Promise<string | undefined>
  /** Stores the text so that a reader sees the whole previous text or the whole new one, never a part. */
  write(key: WalletSyncKey, text: string): Promise<void>
  /** Leaves nothing stored under the key, whether or not something was. */
  remove(key: WalletSyncKey): Promise<void>
}

/** The wallet a saved sync state belongs to. */
export interface WalletSyncKey {
  readonly networkId: MidnightNetworkId
  readonly unshieldedAddress: string
}
