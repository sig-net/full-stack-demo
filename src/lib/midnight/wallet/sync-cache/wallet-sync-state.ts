import { z } from 'zod'

import { midnightNetworkIdSchema } from '@/lib/config/midnight-network-config'
import type { WalletSyncKey } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'

/** The collection segment of a wallet sync state's resource name. */
export const WALLET_SYNC_STATE_COLLECTION = 'wallet-sync-states'

/** `midnight-networks/{networkId}/wallet-sync-states/{unshieldedAddress}`. */
export const walletSyncStateNameSchema = z
  .string()
  .regex(
    new RegExp(
      `^midnight-networks/(?:${midnightNetworkIdSchema.options.join('|')})/${WALLET_SYNC_STATE_COLLECTION}/[^/]+$`,
    ),
    `expected midnight-networks/{networkId}/${WALLET_SYNC_STATE_COLLECTION}/{unshieldedAddress}`,
  )

/** The saved sync state of one wallet on one network. */
export const walletSyncStateSchema = z.object({
  name: walletSyncStateNameSchema,
  /** The stored text, or null once the state was removed. */
  text: z.string().nullable(),
  createTime: z.date(),
  updateTime: z.date(),
})

export type WalletSyncState = z.infer<typeof walletSyncStateSchema>

export function walletSyncStateName(key: WalletSyncKey): string {
  return `midnight-networks/${key.networkId}/${WALLET_SYNC_STATE_COLLECTION}/${key.unshieldedAddress}`
}
