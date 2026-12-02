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
    run: (
      faucet: LocalMidnightFaucetServiceSeedImpl,
      seen: Seen,
      releaseStops: () => void,
    ) => Promise<void>
    /** An open that settles only when its signal aborts, in place of one that succeeds. */
    hangs?: boolean
    /** Whether every stop stays pending until the case releases it. */
    holdStops?: boolean
    expected: { opens: number; stops: number; aborted: boolean[] }
  }>([
    {
      name: 'two fundings open the wallet once',
      run: async (faucet) => {
        await Promise.allSettled([
          faucet.fundNight({ unshieldedAddress: UNSHIELDED_ADDRESS }),
          faucet.fundNight({ unshieldedAddress: UNSHIELDED_ADDRESS }),
        ])
      },
      expected: { opens: 1, stops: 0, aborted: [false] },
    },
    {
      name: 'stop stops the opened wallet',
      run: async (faucet) => {
        await faucet.fundNight({ unshieldedAddress: UNSHIELDED_ADDRESS }).catch(() => undefined)
        await faucet.stop()
      },
      expected: { opens: 1, stops: 1, aborted: [false] },
    },
    {
      name: 'stop before any funding does nothing',
      run: async (faucet) => {
        await expect(faucet.stop()).resolves.toBeUndefined()
      },
      expected: { opens: 0, stops: 0, aborted: [] },
    },
    {
      name: 'stop during an open aborts it and does not reject',
      hangs: true,
      run: async (faucet) => {
        const funding = faucet.fundNight({ unshieldedAddress: UNSHIELDED_ADDRESS })
        await settle()
        await expect(faucet.stop()).resolves.toBeUndefined()
        await expect(funding).rejects.toThrow('The faucet wallet was stopped')
      },
      expected: { opens: 1, stops: 0, aborted: [true] },
    },
    {
      name: "a funding after a stop waits for the stopped wallet's last write",
      holdStops: true,
      run: async (faucet, seen, releaseStops) => {
        await faucet.fundNight({ unshieldedAddress: UNSHIELDED_ADDRESS }).catch(() => undefined)
        const stopping = faucet.stop()
        const funding = faucet
          .fundNight({ unshieldedAddress: UNSHIELDED_ADDRESS })
          .catch(() => undefined)
        await settle()
        expect(seen.signals).toHaveLength(1)
        releaseStops()
        await stopping
        await funding
      },
      expected: { opens: 2, stops: 1, aborted: [false, false] },
    },
  ])('$name', async ({ run, hangs = false, holdStops = false, expected }) => {
    const seen: Seen = { signals: [], stops: 0 }
    let releaseStops = (): void => undefined
    const stopsReleased = new Promise<void>((resolve) => {
      releaseStops = resolve
    })
    const open: OpenWallet = (_keys, _onProgress, signal) => {
      seen.signals.push(signal)
      if (hangs) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(signal.reason)
          })
        })
      }
      const opened: OpenedCachedWallet = {
        // The funding fails at its first read of the wallet, after the open.
        facade: mock<WalletFacade>('WalletFacade', {
          waitForSyncedState: () => Promise.reject(new Error('no synced state in a unit test')),
        }),
        stop: async () => {
          seen.stops += 1
          if (holdStops) await stopsReleased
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
    await run(faucet, seen, releaseStops)
    expect(seen.signals).toHaveLength(expected.opens)
    expect(seen.stops).toBe(expected.stops)
    expect(seen.signals.map((signal) => signal.aborted)).toEqual(expected.aborted)
  })
})

/** What the scripted opens of one case saw. */
interface Seen {
  signals: AbortSignal[]
  stops: number
}

/** Lets a settled open's handlers run before the next call. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
