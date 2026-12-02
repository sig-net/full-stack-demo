import type { WalletFacade } from '@midnightntwrk/wallet-sdk-facade'
import { describe, expect, test } from 'vitest'

import { MIDNIGHT_NETWORK_DEFAULTS } from '@/lib/config/midnight-network-config'
import { GENESIS_MINT_WALLET_SEED } from '@/lib/midnight/local-faucet-v1/local-midnight-faucet-service'
import { LocalMidnightFaucetServiceSeedImpl } from '@/lib/midnight/local-faucet-v1/local-midnight-faucet-service-seed-impl'
import type {
  OpenedCachedWallet,
  OpenWallet,
} from '@/lib/midnight/wallet/sync-cache/open-cached-wallet'
import { mock } from '@/lib/testing/mock'
import { RecordingLogger } from '@/lib/testing/recording-logger'

const UNSHIELDED_ADDRESS = 'mn_addr_undeployed1recipient'

describe('LocalMidnightFaucetServiceSeedImpl', () => {
  test.each<{
    name: string
    run: (faucet: LocalMidnightFaucetServiceSeedImpl) => Promise<void>
    expected: { opens: number; stops: number }
  }>([
    {
      name: 'two fundings open the wallet once',
      run: async (faucet) => {
        await Promise.allSettled([
          faucet.fundNight({ unshieldedAddress: UNSHIELDED_ADDRESS }),
          faucet.fundNight({ unshieldedAddress: UNSHIELDED_ADDRESS }),
        ])
      },
      expected: { opens: 1, stops: 0 },
    },
    {
      name: 'stop stops the opened wallet',
      run: async (faucet) => {
        await faucet.fundNight({ unshieldedAddress: UNSHIELDED_ADDRESS }).catch(() => undefined)
        await faucet.stop()
      },
      expected: { opens: 1, stops: 1 },
    },
    {
      name: 'stop before any funding does nothing',
      run: async (faucet) => {
        await expect(faucet.stop()).resolves.toBeUndefined()
      },
      expected: { opens: 0, stops: 0 },
    },
  ])('$name', async ({ run, expected }) => {
    let opens = 0
    let stops = 0
    const open: OpenWallet = () => {
      opens += 1
      const opened: OpenedCachedWallet = {
        // The funding fails at its first read of the wallet, after the open.
        facade: mock<WalletFacade>('WalletFacade', {
          waitForSyncedState: () => Promise.reject(new Error('no synced state in a unit test')),
        }),
        stop: () => {
          stops += 1
          return Promise.resolve()
        },
      }
      return Promise.resolve(opened)
    }
    const faucet = new LocalMidnightFaucetServiceSeedImpl(
      MIDNIGHT_NETWORK_DEFAULTS.undeployed,
      GENESIS_MINT_WALLET_SEED,
      open,
      new RecordingLogger(),
    )
    await run(faucet)
    expect(opens).toBe(expected.opens)
    expect(stops).toBe(expected.stops)
  })
})
