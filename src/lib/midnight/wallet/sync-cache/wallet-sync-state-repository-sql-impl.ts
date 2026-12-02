import 'server-only'

import type { DatabaseExecutor } from '@/lib/db/database'
import { midnightWalletSyncStatesV1 } from '@/lib/db/schema'
import {
  type WalletSyncState,
  walletSyncStateSchema,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-state'
import type { WalletSyncStateRepository } from '@/lib/midnight/wallet/sync-cache/wallet-sync-state-repository'
import { SQLRepository } from '@/lib/repository/repository-sql-impl'

export class WalletSyncStateRepositorySQLImpl
  extends SQLRepository<WalletSyncState, typeof midnightWalletSyncStatesV1>
  implements WalletSyncStateRepository
{
  constructor(database: DatabaseExecutor) {
    super(
      database,
      midnightWalletSyncStatesV1,
      walletSyncStateSchema,
      toWalletSyncStateRow,
      fromWalletSyncStateRow,
    )
  }
}

type WalletSyncStateRow = typeof midnightWalletSyncStatesV1.$inferSelect

function toWalletSyncStateRow(state: WalletSyncState): WalletSyncStateRow {
  return {
    name: state.name,
    text: state.text,
    createTime: state.createTime,
    updateTime: state.updateTime,
  }
}

function fromWalletSyncStateRow(row: WalletSyncStateRow): WalletSyncState {
  return {
    name: row.name,
    text: row.text,
    createTime: row.createTime,
    updateTime: row.updateTime,
  }
}
