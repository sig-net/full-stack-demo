import { Lifecycle } from '@midnightntwrk/wallet-sdk-capabilities/transactionLifecycle'
import { Either } from 'effect'
import { beforeAll, describe, expect, test } from 'vitest'
import { z } from 'zod'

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
  SDK_WALLET_CLASSES,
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

const lifecycleRecordsSchema = z.looseObject({
  records: z.tuple([z.looseObject({ tx: z.string().min(64) })]),
})

/** The lifecycle records of one transaction, with that transaction wrapped in an object the SDK's parser refuses. */
function wrappedLifecycleTransaction(snapshot: string): {
  readonly transaction: string
  readonly snapshot: string
} {
  const parsed = lifecycleRecordsSchema.parse(JSON.parse(snapshot))
  const [record] = parsed.records
  return {
    transaction: record.tx,
    snapshot: JSON.stringify({ ...parsed, records: [{ ...record, tx: { wrapped: record.tx } }] }),
  }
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

  test('stops the trial sub-wallets it restored', async () => {
    const stopped: string[] = []
    const observed =
      <Args extends unknown[], Wallet extends { stop: () => Promise<void> }, Failure>(
        part: string,
        build: (...args: Args) => {
          tryRestore: (snapshot: string) => Either.Either<Wallet, Failure>
        },
      ) =>
      (...args: Args): { tryRestore: (snapshot: string) => Either.Either<Wallet, Failure> } => {
        const walletClass = build(...args)
        return {
          tryRestore: (snapshot) =>
            Either.map(walletClass.tryRestore(snapshot), (wallet) => {
              const stop = wallet.stop.bind(wallet)
              wallet.stop = () => {
                stopped.push(part)
                return stop()
              }
              return wallet
            }),
        }
      }
    const state = await restoreWalletState(
      fixture.envelope,
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
      {
        shielded: observed('shielded', SDK_WALLET_CLASSES.shielded),
        unshielded: observed('unshielded', SDK_WALLET_CLASSES.unshielded),
        dust: observed('dust', SDK_WALLET_CLASSES.dust),
      },
    )
    expect(state).not.toHaveProperty('rejection')
    expect(stopped.toSorted()).toEqual(['dust', 'shielded', 'unshielded'])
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
    const detail = 'detail' in refusal ? refusal.detail : ''
    expect(detail).toMatch(/^the [a-z ]+ snapshot cannot be restored: [\w@/.-]+$/)
    expect(detail).toContain(`the ${part} snapshot cannot be restored: `)
  })

  test('a lifecycle record the SDK cannot parse keeps its transaction out of the detail', async () => {
    const { transaction, snapshot } = wrappedLifecycleTransaction(
      fixture.withLifecycleRecord.snapshots.transactionLifecycle,
    )
    expect(snapshot).toContain(transaction)
    const refusal = await restoreWalletState(
      await withSnapshots({ transactionLifecycle: snapshot }),
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
    )
    expect(refusal).toMatchObject({ rejection: 'snapshot-unreadable' })
    const detail = 'detail' in refusal ? refusal.detail : ''
    expect(detail).toMatch(/^the transaction lifecycle snapshot cannot be restored: [\w@/.-]+$/)
    expect(detail).not.toContain(transaction)
    expect(detail).not.toContain(transaction.slice(0, 32))
  })
})

describe('captureWalletSnapshots', () => {
  test('captures snapshots that restore again', async () => {
    const state = await restored(fixture.envelope)
    const facade = await initialiseWalletFacade(
      fixture.keys,
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
      { restored: state },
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
