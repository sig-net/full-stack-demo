import { Lifecycle } from '@midnightntwrk/wallet-sdk-capabilities/transactionLifecycle'
import { beforeAll, describe, expect, test } from 'vitest'

import { initialiseWalletFacade, SYNC_BATCH_SIZES } from '@/lib/midnight/wallet/seed-wallet-facade'
import {
  sealWalletSyncEnvelope,
  type WalletSyncEnvelope,
  type WalletSyncSnapshots,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import {
  captureWalletSnapshots,
  type RestoredWalletState,
  restoreWalletState,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-facade-state'
import {
  buildWalletSyncFixture,
  WALLET_SYNC_FIXTURE_CONFIG,
  type WalletSyncFixture,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-fixtures'
import { snapshotFacts } from '@/lib/midnight/wallet/sync-cache/wallet-sync-snapshot-facts'

let fixture: WalletSyncFixture

beforeAll(async () => {
  fixture = await buildWalletSyncFixture()
})

function withSnapshots(changed: Partial<WalletSyncSnapshots>): Promise<WalletSyncEnvelope> {
  const { envelope } = fixture
  return sealWalletSyncEnvelope({ ...envelope, snapshots: { ...envelope.snapshots, ...changed } })
}

/** The snapshot with its `state` replaced. */
function withState(snapshot: string, state: unknown): string {
  const parsed: unknown = JSON.parse(snapshot)
  if (typeof parsed !== 'object' || parsed === null) throw new Error('not a JSON object')
  return JSON.stringify({ ...parsed, state })
}

async function restored(envelope: WalletSyncEnvelope): Promise<RestoredWalletState> {
  const state = await restoreWalletState(
    envelope,
    WALLET_SYNC_FIXTURE_CONFIG,
    SYNC_BATCH_SIZES.server,
  )
  if ('rejection' in state) throw new Error(`refused: ${state.detail}`)
  return state
}

describe('restoreWalletState', () => {
  test('restores the snapshots a wallet wrote', async () => {
    const { envelope } = fixture
    const state = await restored(envelope)
    expect(state.snapshots).toEqual(envelope.snapshots)
    expect(state.savedAt).toBe(envelope.savedAt)
    expect(await state.history.serialize()).toBe(envelope.snapshots.transactionHistory)
    expect(state.lifecycle).toEqual(Lifecycle.empty())
  })

  test.each<{
    name: string
    part: string
    damage: (snapshots: WalletSyncSnapshots) => Partial<WalletSyncSnapshots>
  }>([
    {
      name: 'refuses a shielded snapshot the SDK cannot restore',
      part: 'shielded',
      damage: ({ shielded }) => ({ shielded: withState(shielded, '') }),
    },
    {
      name: 'refuses an unshielded snapshot the SDK cannot restore',
      part: 'unshielded',
      damage: ({ unshielded }) => ({ unshielded: withState(unshielded, {}) }),
    },
    {
      name: 'refuses a DUST snapshot the SDK cannot restore',
      part: 'dust',
      damage: ({ dust }) => ({ dust: withState(dust, '') }),
    },
    {
      name: 'refuses a transaction history the SDK cannot restore',
      part: 'transaction history',
      damage: () => ({ transactionHistory: 'not a transaction history' }),
    },
    {
      name: 'refuses lifecycle records the SDK cannot restore',
      part: 'transaction lifecycle',
      damage: () => ({ transactionLifecycle: 'not lifecycle records' }),
    },
  ])('$name', async ({ part, damage }) => {
    const envelope = await withSnapshots(damage(fixture.envelope.snapshots))
    const refusal = await restoreWalletState(
      envelope,
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
    )
    expect(refusal).toMatchObject({ rejection: 'snapshot-unreadable' })
    expect('detail' in refusal ? refusal.detail : '').toContain(
      `the ${part} snapshot cannot be restored: `,
    )
  })
})

describe('captureWalletSnapshots', () => {
  test('captures snapshots that restore again', async () => {
    const state = await restored(fixture.envelope)
    const facade = await initialiseWalletFacade(
      fixture.keys,
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
      { history: state.history, restored: state },
    )
    try {
      const captured = await captureWalletSnapshots(facade, state.history)
      const again = await restored(await withSnapshots(captured))
      expect(snapshotFacts(again.snapshots)).toEqual(snapshotFacts(fixture.envelope.snapshots))
    } finally {
      await facade.stop()
    }
  })
})
