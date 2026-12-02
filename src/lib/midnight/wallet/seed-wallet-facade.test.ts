import { InMemoryTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk-abstractions'
import type { DustWalletTypes } from '@midnightntwrk/wallet-sdk-dust-wallet'
import {
  type FacadeState,
  mergeWalletEntries,
  WalletEntrySchema,
  WalletFacade,
} from '@midnightntwrk/wallet-sdk-facade'
import { describe, expect, test } from 'vitest'

import { dustWalletConfiguration, totalDust } from '@/lib/midnight/wallet/seed-wallet-facade'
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
    { name: 'the DUST wallet starts at the ledger 9 upgrade', syncBatchSize: 100 },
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
    })
  })
})
