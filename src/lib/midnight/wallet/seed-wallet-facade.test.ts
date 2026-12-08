import { InMemoryTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk-abstractions'
import type { DustWalletTypes } from '@midnightntwrk/wallet-sdk-dust-wallet'
import {
  type FacadeState,
  mergeWalletEntries,
  WalletEntrySchema,
  WalletFacade,
} from '@midnightntwrk/wallet-sdk-facade'
import { beforeAll, describe, expect, test } from 'vitest'

import {
  dustWalletConfiguration,
  initialiseWalletFacade,
  SYNC_BATCH_SIZES,
  totalDust,
} from '@/lib/midnight/wallet/seed-wallet-facade'
import type { WalletSyncEnvelope } from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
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
import { mock } from '@/lib/testing/mock'

describe('totalDust', () => {
  test.each<{ name: string; generatedNow: bigint[]; expected: bigint }>([
    { name: 'no coins', generatedNow: [], expected: 0n },
    { name: 'one spendable coin', generatedNow: [3n], expected: 3n },
    {
      name: 'a spendable coin and one a transaction in flight spends',
      generatedNow: [3n, 4n],
      expected: 7n,
    },
  ])('$name', ({ generatedNow, expected }) => {
    const dust = mock<FacadeState['dust']>('DustWalletState', {
      totalCoins: generatedNow.map((value) =>
        mock<DustWalletTypes.DustFullInfo>('DustFullInfo', { generatedNow: value }),
      ),
    })
    expect(totalDust(dust)).toBe(expected)
  })
})

describe('dustWalletConfiguration', () => {
  test.each<{ name: string; syncBatchSize: number }>([
    {
      name: 'the DUST wallet starts at the ledger 9 upgrade and looks nullifiers up at level 2',
      syncBatchSize: 100,
    },
  ])('$name', ({ syncBatchSize }) => {
    const cfg = WalletFacade.resolveConfiguration({
      networkId: 'undeployed',
      indexerClientConnection: {
        indexerHttpUrl: 'http://127.0.0.1:9/api/v4/graphql',
        indexerWsUrl: 'ws://127.0.0.1:9/api/v4/graphql/ws',
      },
      provingServerUrl: new URL('http://127.0.0.1:9'),
      relayURL: new URL('ws://127.0.0.1:9'),
      costParameters: { additionalFeeOverhead: 0n, feeBlocksMargin: 5 },
      txHistoryStorage: new InMemoryTransactionHistoryStorage(
        WalletEntrySchema,
        mergeWalletEntries,
      ),
    })
    expect(dustWalletConfiguration(cfg, syncBatchSize)).toMatchObject({
      skipLedgerV8DustHistory: true,
      batchUpdates: { size: syncBatchSize },
      anonymityLevel: 2,
    })
  })
})

describe('initialiseWalletFacade', () => {
  let fixture: WalletSyncFixture

  beforeAll(async () => {
    fixture = await buildWalletSyncFixture()
  })

  async function restored(envelope: WalletSyncEnvelope): Promise<RestoredWalletState> {
    const state = await restoreWalletState(
      envelope,
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
    )
    if ('rejection' in state) throw new Error(`refused: ${state.detail}`)
    return state
  }

  test.each<{
    name: string
    envelope: () => WalletSyncEnvelope
    check: (facade: WalletFacade, state: RestoredWalletState) => Promise<void>
  }>([
    {
      name: 'builds a facade from restored state',
      envelope: () => fixture.envelope,
      check: async (facade, state) => {
        const captured = await captureWalletSnapshots(facade, state.history)
        expect(snapshotFacts(captured)).toEqual(snapshotFacts(fixture.envelope.snapshots))
      },
    },
    {
      name: 'takes its history from the restored state',
      envelope: () => fixture.envelope,
      check: async (facade, state) => {
        const captured = await captureWalletSnapshots(facade, state.history)
        expect(captured.transactionHistory).toBe(fixture.envelope.snapshots.transactionHistory)
        expect(await facade.getAllFromTxHistory()).toHaveLength(1)
      },
    },
    {
      name: 'a restored facade starts from the saved lifecycle records',
      envelope: () => fixture.withLifecycleRecord,
      check: async (facade, state) => {
        expect(state.lifecycle.records).toHaveLength(1)
        expect(await facade.transactionLifecycleService.serializeState()).toBe(
          fixture.withLifecycleRecord.snapshots.transactionLifecycle,
        )
      },
    },
  ])('$name', async ({ envelope, check }) => {
    const state = await restored(envelope())
    const facade = await initialiseWalletFacade(
      fixture.keys,
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
      { restored: state },
    )
    try {
      await check(facade, state)
    } finally {
      await facade.stop()
    }
  })

  test('uses the history it is given when nothing is restored', async () => {
    const { history } = await restored(fixture.envelope)
    const facade = await initialiseWalletFacade(
      fixture.keys,
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
      { history },
    )
    try {
      expect(await facade.getAllFromTxHistory()).toEqual(await history.getAll())
      expect(await history.getAll()).toHaveLength(1)
    } finally {
      await facade.stop()
    }
  })
})
